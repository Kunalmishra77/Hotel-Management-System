"use server";

/**
 * Reservation lifecycle — 03 T-17/T-19/T-20 (FR-9/10/12, AC-12/15/16/17/18).
 *
 * cancel / check-in / check-out. Each: validate → authorize → assert the state
 * transition is legal (`canTransition`) → atomic status + room-status + folio
 * effects → event + audit. Illegal transitions (e.g. check-in a CANCELLED
 * booking, AC-18) are refused by the state machine, not the UI.
 */
import { requireUser } from "@/lib/auth";
import { authorize, hasPermission } from "@/lib/permissions";
import { writeAudit } from "@/lib/audit";
import { emitEvent, type EventCapableTx } from "@/lib/events";
import { DomainError, ErrorCode, NotFoundError } from "@/lib/errors";
import { toResult, type Result } from "@/lib/result";
import { roomGstBps } from "@/lib/constants/gst";
import {
  ensureFolio,
  folioBalance,
  postBookingExtrasTx,
  postPaymentTx,
  postRoomChargesTx,
  autoIssueInvoiceOnCheckout,
  roundOffPaise,
  activeLines,
  activeRoomNightKeys,
  nextRoomRevision,
  EARLY_DEPARTURE_PREFIX,
  type BillingPostTx, type BillingBulkTx } from "@/features/billing";
import { canTransition } from "./domain/transitions";
import { allocationsOn, earlyCheckoutPlan, leavesOnArrivalDay, tailAllocations } from "./domain/allocations";
import { advanceReceivedAt } from "./domain/advance-date";
import { priceReservation } from "./domain/pricing";
import { reservationDb, withReservationContext } from "./internal";
import { cancelReservationSchema, checkInSchema, checkOutSchema } from "./schema";

type LoadedReservation = {
  id: string;
  propertyId: string;
  code: string;
  status: string;
  nights: number;
  ratePaise: number;
  discountPaise: number;
  extraBedPaise: number;
  taxPaise: number;
  otherChargesPaise: number;
  advancePaise: number;
  advanceMode: "CASH" | "CREDIT_CARD" | "DEBIT_CARD" | "UPI" | "BANK_TRANSFER" | "ONLINE" | "CORPORATE_CREDIT" | null;
  advanceReceivedOn: Date | null;
  settlementIntent: string;
  checkInDate: Date;
  checkOutDate: Date;
  allocations: { id: string; roomId: string; startDate: Date; endDate: Date }[];
  corporateId: string | null;
};

const LOAD_SELECT = {
  id: true, propertyId: true, code: true, status: true, nights: true,
  ratePaise: true, discountPaise: true, extraBedPaise: true, taxPaise: true,
  otherChargesPaise: true, advancePaise: true, advanceMode: true, advanceReceivedOn: true, settlementIntent: true,
  checkInDate: true, checkOutDate: true, corporateId: true,
  allocations: { select: { id: true, roomId: true, startDate: true, endDate: true } },
} as const;

export type LifecycleResult = { id: string; status: string };

/** Cancel a booking (AC-12): release allocations, free rooms, emit event. 🔒 */
export async function cancelReservation(input: unknown): Promise<Result<LifecycleResult>> {
  return toResult(async () => {
    const data = cancelReservationSchema.parse(input);
    const user = await requireUser();
    const client = reservationDb(user);
    const r = (await client.reservation.findFirst({
      where: { id: data.reservationId },
      select: LOAD_SELECT,
    })) as LoadedReservation | null;
    if (!r) throw new NotFoundError("Reservation not found.");
    authorize(user, "reservation:cancel", r.propertyId, { reason: data.reason });

    if (!canTransition(r.status as never, "CANCELLED")) {
      throw new DomainError(ErrorCode.ILLEGAL_TRANSITION);
    }

    return withReservationContext(user, () =>
      client.$transaction(async (tx) => {
        const flipped = await tx.reservation.updateMany({
          where: { id: r.id, status: r.status as never },
          data: { status: "CANCELLED" },
        });
        if (flipped.count !== 1) {
          throw new DomainError(ErrorCode.CONFLICT, "This booking is no longer available to cancel.");
        }
        await tx.roomAllocation.deleteMany({ where: { reservationId: r.id } });
        // Only a room this booking was holding as RESERVED goes back to vacant —
        // cancelling a future stay used to mark a room VACANT while another guest
        // was sleeping in it (or while it still needed cleaning).
        const held = await tx.room.findMany({
          where: { id: { in: r.allocations.map((a) => a.roomId) }, status: "RESERVED" },
          select: { id: true },
        });
        await freeRooms(tx as unknown as RoomStatusTx, r, "VACANT", "cancelled", held.map((h) => h.id));
        await emitEvent(tx, {
          type: "ReservationCancelled",
          aggregateId: r.id,
          propertyId: r.propertyId,
          payload: { reason: data.reason },
        });
        await writeAudit(tx, {
          action: "reservation:cancel",
          entityType: "Reservation",
          entityId: r.id,
          propertyId: r.propertyId,
          reason: data.reason,
          before: { status: r.status },
          after: { status: "CANCELLED" },
        });
        return { id: r.id, status: "CANCELLED" };
      }),
    );
  });
}

/** Check in (AC-15): IN_HOUSE, rooms OCCUPIED, folio ensured, GuestCheckedIn. */
export async function checkIn(input: unknown): Promise<Result<LifecycleResult>> {
  return toResult(async () => {
    const { reservationId } = checkInSchema.parse(input);
    const user = await requireUser();
    const client = reservationDb(user);
    const r = (await client.reservation.findFirst({
      where: { id: reservationId },
      select: LOAD_SELECT,
    })) as LoadedReservation | null;
    if (!r) throw new NotFoundError("Reservation not found.");
    authorize(user, "checkin:perform", r.propertyId);

    if (!canTransition(r.status as never, "IN_HOUSE")) {
      throw new DomainError(ErrorCode.ILLEGAL_TRANSITION); // AC-18
    }
    // Never check a guest in with no room — that creates an IN_HOUSE booking that is
    // billed full-stay but has nowhere to put the guest (and then can't be extended or
    // moved). A reactivated no-show, whose rooms were released, must be re-assigned first.
    if (r.allocations.length === 0) {
      throw new DomainError(ErrorCode.VALIDATION_FAILED, "No room assigned.", {
        publicMessage: "Assign a room to this booking before checking in.",
      });
    }

    return withReservationContext(user, () =>
      client.$transaction(async (tx) => {
        // Compare-and-swap: win the transition before any money posts, so two
        // concurrent check-ins can't both run the advance/extras postings (the
        // loser's tx rolls back on the CONFLICT).
        const flipped = await tx.reservation.updateMany({
          where: { id: r.id, status: r.status as never },
          // In the house means in a room: an OTA "needs attention" flag (oversell /
          // mapping missing) is resolved once reception checks the guest in (03 FR-14).
          data: { status: "IN_HOUSE", checkInAt: new Date(), needsAttention: null },
        });
        if (flipped.count !== 1) {
          throw new DomainError(ErrorCode.CONFLICT, "This booking is no longer available to check in.");
        }
        const folioId = await ensureFolio(tx, { reservationId: r.id, propertyId: r.propertyId });

        // T4: money received at booking becomes a folio PAYMENT, so the folio —
        // not the reservation snapshot — reflects it. Idempotent by reference, so
        // a re-check-in can never double-post the advance.
        if (r.advancePaise > 0) {
          const reference = `ADVANCE:${r.id}`;
          const already = await tx.payment.findFirst({ where: { folioId, reference }, select: { id: true } });
          // Before arrival the folio read ₹0, so staff sometimes recorded the same
          // advance again with Take payment (client, 26 Nov 2026 — Satyam Sahay).
          // A pre-arrival payment of exactly the advance IS the advance: posting it
          // again would credit the guest twice.
          const enteredByHand = already
            ? null
            : await tx.payment.findFirst({
                where: {
                  folioId,
                  isRefund: false,
                  amountPaise: BigInt(r.advancePaise),
                  OR: [{ reference: null }, { NOT: { reference: { startsWith: "ADVANCE:" } } }],
                },
                select: { id: true },
              });
          if (!already && !enteredByHand) {
            await postPaymentTx(tx as unknown as BillingPostTx, {
              folioId,
              propertyId: r.propertyId,
              // The mode chosen at booking; old bookings fall back to the intent.
              mode: r.advanceMode ?? (r.settlementIntent === "ALREADY_PAID" ? "ONLINE" : "CASH"),
              amountPaise: r.advancePaise,
              reference,
              receivedById: user.userId,
              // Dated to the day the guest actually paid (picked at booking).
              ...(r.advanceReceivedOn ? { receivedAt: advanceReceivedAt(r.advanceReceivedOn) } : {}),
            });
          }
        }

        // Full-stay billing (transparency): at check-in the folio shows the WHOLE
        // booked amount — the non-room extras AND every booked room-night — rather
        // than trickling in via the night audit. So reception sees exactly what the
        // guest owes for the nights booked and collects it, with no "₹0 / why is it
        // 0" confusion. Both postings are idempotent: the EXTRA_BED/MISC/DISCOUNT
        // guard and the ROOM (folioId, businessDate) unique index mean a re-run OR
        // the nightly audit never double-charges. An early check-out later reverses
        // the unused future nights.
        const property = await tx.property.findFirst({ where: { id: r.propertyId }, select: { state: true } });
        if (property) {
          if (r.extraBedPaise > 0 || r.otherChargesPaise > 0 || r.discountPaise > 0) {
            const already = await tx.folioLine.findFirst({
              where: { folioId, type: { in: ["EXTRA_BED", "MISC", "DISCOUNT"] } },
              select: { id: true },
            });
            if (!already) {
              await postBookingExtrasTx(tx as unknown as BillingPostTx, {
                folioId,
                propertyId: r.propertyId,
                propertyState: property.state,
                extraBedPaise: r.extraBedPaise,
                otherChargesPaise: r.otherChargesPaise,
                discountPaise: r.discountPaise,
                // The booking discount is on the room → it lowers the room's taxable value and GST.
                discountRateBps: roomGstBps(r.ratePaise),
                businessDate: r.checkInDate,
                postedById: user.userId,
              });
            }
          }

          // Keys on nights that still carry an ACTIVE room charge: a REVERSED
          // night (an earlier rate correction, a transfer) must be billable
          // again, and a date-only check would treat it as already billed.
          const roomLines = await tx.folioLine.findMany({
            where: { folioId },
            select: { id: true, type: true, amountPaise: true, cgstPaise: true, sgstPaise: true, igstPaise: true, businessDate: true, revision: true, reversalOfId: true },
          });
          const posted = activeRoomNightKeys(roomLines);
          const nightDates = stayNightDates(r.checkInDate, r.checkOutDate);
          // Day-use (check-in === check-out) is a single billable day.
          const toCharge = nightDates.length > 0 ? nightDates : [r.checkInDate];
          // Every unbilled night in one insert (a 15-night group stay used to time out here).
          await postRoomChargesTx(tx as unknown as BillingBulkTx, toCharge
            .filter((businessDate) => !posted.has(dateKey(businessDate)))
            .map((businessDate) => ({
              folioId,
              propertyId: r.propertyId,
              propertyState: property.state,
              ratePaise: r.ratePaise,
              businessDate,
              revision: nextRoomRevision(roomLines, businessDate),
              postedById: user.userId,
            })));
        }

        // Only the room(s) the guest sleeps in from arrival: a split stay's later
        // room is still someone else's (or free) until the switch night.
        const arrivalRooms = allocationsOn(r.allocations, r.checkInDate);
        await freeRooms(tx as unknown as RoomStatusTx, r, "OCCUPIED", "check-in", arrivalRooms.length > 0 ? arrivalRooms.map((a) => a.roomId) : undefined);
        await emitEvent(tx, {
          type: "GuestCheckedIn",
          aggregateId: r.id,
          propertyId: r.propertyId,
          payload: { code: r.code },
        });
        await writeAudit(tx, {
          action: "reservation:check-in",
          entityType: "Reservation",
          entityId: r.id,
          propertyId: r.propertyId,
          before: { status: r.status },
          after: { status: "IN_HOUSE" },
        });
        return { id: r.id, status: "IN_HOUSE" };
      // Full-stay billing posts one room-night per booked night (line + event +
      // audit). A long booking (e.g. a 15-night or month-long stay) is dozens of
      // sequential writes over the network, which blows Prisma's 5s default and
      // made check-in fail intermittently. Give it the same budget the other
      // multi-write reservation paths use (generous, so even a month fits).
      }, { maxWait: 10_000, timeout: 30_000 }),
    );
  });
}

/** Check out (AC-16/17): balance gate (unless settled or folio:defer), rooms HOUSEKEEPING. */
export async function checkOut(input: unknown): Promise<Result<LifecycleResult>> {
  return toResult(async () => {
    const { reservationId, defer, asBooked, stayedLate, unusedNights } = checkOutSchema.parse(input);
    const user = await requireUser();
    const client = reservationDb(user);
    const r = (await client.reservation.findFirst({
      where: { id: reservationId },
      select: LOAD_SELECT,
    })) as LoadedReservation | null;
    if (!r) throw new NotFoundError("Reservation not found.");
    authorize(user, "checkout:perform", r.propertyId);
    // Booked-dates check-out is for importing past stays only.
    if (asBooked) authorize(user, "data:import", r.propertyId);

    if (!canTransition(r.status as never, "CHECKED_OUT")) {
      throw new DomainError(ErrorCode.ILLEGAL_TRANSITION);
    }

    // Property state for GST on any un-accrued room-nights (immutable enough to read
    // outside the tx). The FOLIO is the money truth (business-rules.md §6).
    const property = await client.property.findFirst({
      where: { id: r.propertyId },
      select: { state: true, timezone: true },
    });

    // Early check-out: a guest leaving BEFORE their booked check-out is billed only
    // for the nights actually stayed (check-in → today, property-local), never the
    // full booking. We clamp the stay to today (min 1 night), so only stayed nights
    // post and the booking record + room availability reflect the real departure.
    const todayStr = property?.timezone
      ? new Date().toLocaleDateString("en-CA", { timeZone: property.timezone })
      : new Date().toISOString().slice(0, 10);
    const todayDate = new Date(`${todayStr}T00:00:00.000Z`);
    const minCheckOut = new Date(Date.UTC(r.checkInDate.getUTCFullYear(), r.checkInDate.getUTCMonth(), r.checkInDate.getUTCDate() + 1));
    let effectiveCheckOut = r.checkOutDate;
    if (asBooked) {
      // An imported past stay: the booked dates ARE what happened.
    } else if (todayDate.getTime() < r.checkOutDate.getTime()) {
      effectiveCheckOut = todayDate.getTime() < minCheckOut.getTime() ? minCheckOut : todayDate;
    } else if (todayDate.getTime() > r.checkOutDate.getTime() && stayedLate) {
      // Staff confirmed the guest really stayed past the booked check-out: bill
      // every night through today. Without that confirmation a late press is a
      // forgotten check-out and bills to the booked date (client rule, 15 Nov 2026).
      effectiveCheckOut = todayDate;
    }
    const isEarly = effectiveCheckOut.getTime() < r.checkOutDate.getTime();
    const effectiveNights = stayNightDates(r.checkInDate, effectiveCheckOut).length;

    // ONE transaction, so the balance we gate on and the status flip are atomic and
    // consistent (no TOCTOU): lock the folio FOR UPDATE first, so a concurrent charge/
    // payment OR a racing night-audit room-night insert serializes behind us. Then
    // post any un-accrued room-nights, derive the LIVE balance under the lock, gate,
    // and compare-and-swap the status.
    const result = await withReservationContext(user, () =>
      client.$transaction(async (tx) => {
        // 19 addendum (FR-17): un-accepted/un-settled POS orders (incl. guest QR
        // REQUESTED ones) are pending charges that can't be deferred — a REQUESTED
        // order posts NO folio line, so it would be invisible to the balance gate
        // below. Checked FIRST so staff resolve (accept→settle / reject) them
        // before check-out, never orphaning a charge on a checked-out reservation
        // (from which settleToFolio would be impossible).
        const pendingPos = await tx.posOrder.count({
          where: { reservationId: r.id, status: { in: ["REQUESTED", "OPEN"] } },
        });
        if (pendingPos > 0) {
          throw new DomainError(ErrorCode.POS_ORDERS_PENDING, undefined, { details: { pendingPos } });
        }

        const folio = await tx.folio.findFirst({ where: { reservationId: r.id }, select: { id: true } });

        let balancePaise: number;
        // What this stay has actually been billed for its room — the figure the
        // balance gate cannot see, because an unbilled stay balances to exactly 0.
        let roomChargedPaise: number;
        if (folio) {
          // Row-lock the folio: a concurrent FolioLine insert (POS charge, night audit)
          // takes a FOR KEY SHARE on this row for FK validation and blocks until we
          // commit, so our pre-check + inserts can't race a duplicate room-night.
          await tx.$executeRaw`SELECT id FROM "Folio" WHERE id = ${folio.id} FOR UPDATE`;

          const roomLines = await tx.folioLine.findMany({
            where: { folioId: folio.id },
            select: { id: true, type: true, amountPaise: true, cgstPaise: true, sgstPaise: true, igstPaise: true, businessDate: true, revision: true, reversalOfId: true },
          });
          // Nights that still carry an ACTIVE charge — a night reversed earlier
          // (rate correction) has to be re-billed, not treated as already paid for.
          const posted = activeRoomNightKeys(roomLines);
          // Bill only up to the EFFECTIVE check-out (today for an early departure), so
          // a guest leaving early is never charged for nights they didn't stay.
          const toPost = stayNightDates(r.checkInDate, effectiveCheckOut).filter((d) => !posted.has(dateKey(d)));
          if (property) {
            await postRoomChargesTx(tx as unknown as BillingBulkTx, toPost.map((businessDate) => ({
              folioId: folio.id,
              propertyId: r.propertyId,
              propertyState: property.state,
              ratePaise: r.ratePaise,
              businessDate,
              revision: nextRoomRevision(roomLines, businessDate),
              postedById: user.userId,
            })));
          }

          // Early departure (full-stay billing): the unused FUTURE nights were
          // posted at check-in, so reverse every active ROOM line on/after the
          // effective check-out — the guest pays only for nights actually stayed.
          if (isEarly) {
            const reversedOf = new Set(
              (await tx.folioLine.findMany({ where: { folioId: folio.id, type: "REVERSAL" }, select: { reversalOfId: true } }))
                .map((l) => l.reversalOfId).filter((id): id is string => id !== null),
            );
            const unused = await tx.folioLine.findMany({
              where: { folioId: folio.id, type: "ROOM", businessDate: { gte: effectiveCheckOut } },
              select: { id: true, description: true, businessDate: true, unitPaise: true, amountPaise: true, taxRateBps: true, cgstPaise: true, sgstPaise: true, igstPaise: true, hsnSac: true, placeOfSupplyState: true },
            });
            // One insert for every unused night (already-reversed ones skipped) — a long
            // stay leaving early must not outlive the transaction.
            const toReverse = unused.filter((l) => !reversedOf.has(l.id));
            if (toReverse.length) {
              await tx.folioLine.createMany({
                data: toReverse.map((l) => ({
                  folioId: folio.id, type: "REVERSAL" as const,
                  description: `Reversal: ${l.description} (early check-out)`,
                  quantity: 1, unitPaise: -l.unitPaise, amountPaise: -l.amountPaise,
                  taxRateBps: l.taxRateBps, cgstPaise: -l.cgstPaise, sgstPaise: -l.sgstPaise, igstPaise: -l.igstPaise,
                  hsnSac: l.hsnSac, placeOfSupplyState: l.placeOfSupplyState,
                  businessDate: new Date(), reversalOfId: l.id, postedById: user.userId,
                })),
              });
            }

            // Prepaid & non-refundable (typical OTA): keep the money for the unused
            // nights as an early-departure charge. The nights stay reversed, so the
            // room is free and occupancy is true; the charge carries the nights' GST
            // and goes on the bill those nights were sold on (bill-parts.ts).
            if (unusedNights === "retain" && toReverse.length) {
              const all = await tx.folioLine.findMany({ where: { folioId: folio.id }, select: { amountPaise: true, cgstPaise: true, sgstPaise: true, igstPaise: true } });
              const pays = await tx.payment.findMany({ where: { folioId: folio.id }, select: { amountPaise: true, isRefund: true } });
              const credit = -Number(folioBalance(all, pays)); // prepaid money not yet used
              const unusedGross = toReverse.reduce((s, l) => s + Number(l.amountPaise) + l.cgstPaise + l.sgstPaise + l.igstPaise, 0);
              const keep = Math.min(credit, unusedGross);
              if (keep > 0) {
                const bps = toReverse[0]!.taxRateBps;
                const pre = Math.round((keep * 10_000) / (10_000 + bps));
                const gst = keep - pre;
                const cgst = Math.floor(gst / 2);
                const first = toReverse.map((l) => l.businessDate).sort((a, b) => a.getTime() - b.getTime())[0] ?? effectiveCheckOut;
                const fmtD = (d: Date) => d.toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
                await tx.folioLine.create({ data: {
                  folioId: folio.id, type: "MISC",
                  description: `${EARLY_DEPARTURE_PREFIX} — ${toReverse.length} unused night(s) from ${fmtD(first)} (prepaid, non-refundable)`,
                  quantity: 1, unitPaise: pre, amountPaise: BigInt(pre), taxRateBps: bps,
                  cgstPaise: cgst, sgstPaise: gst - cgst, igstPaise: 0,
                  hsnSac: toReverse[0]!.hsnSac, placeOfSupplyState: toReverse[0]!.placeOfSupplyState,
                  businessDate: first, postedById: user.userId,
                } });
              }
            }
          }

          // Whole-rupee round-off: make the BALANCE DUE land on a whole rupee so the
          // amount to collect/refund is clean and a confusing paisa (e.g. −₹0.50 →
          // −₹1) never shows. Rounds the BALANCE, not the bill — so a folio already
          // settled to ₹0 (e.g. an OTA prepay that matched a paisa-level total) stays
          // ₹0 and check-out is never blocked by a phantom ₹0.02. One line, once.
          if (property) {
            const cur = await tx.folioLine.findMany({ where: { folioId: folio.id }, select: { amountPaise: true, cgstPaise: true, sgstPaise: true, igstPaise: true, type: true, description: true } });
            const pays = await tx.payment.findMany({ where: { folioId: folio.id }, select: { amountPaise: true, isRefund: true } });
            const hasRoundOff = cur.some((l) => l.type === "MISC" && l.description === "Round off");
            let balanceNow = 0n;
            for (const l of cur) balanceNow += BigInt(l.amountPaise) + BigInt(l.cgstPaise) + BigInt(l.sgstPaise) + BigInt(l.igstPaise);
            for (const q of pays) balanceNow += q.isRefund ? BigInt(q.amountPaise) : -BigInt(q.amountPaise);
            const adj = roundOffPaise(Number(balanceNow));
            if (adj !== 0 && !hasRoundOff) {
              await tx.folioLine.create({ data: {
                folioId: folio.id, type: "MISC", description: "Round off", quantity: 1,
                unitPaise: adj, amountPaise: BigInt(adj), taxRateBps: 0, cgstPaise: 0, sgstPaise: 0, igstPaise: 0,
                hsnSac: null, placeOfSupplyState: property.state, businessDate: new Date(), postedById: user.userId,
              } });
            }
          }

          const full = await tx.folio.findFirstOrThrow({
            where: { id: folio.id },
            select: {
              lines: { select: { id: true, type: true, amountPaise: true, cgstPaise: true, sgstPaise: true, igstPaise: true, businessDate: true, revision: true, reversalOfId: true } },
              payments: { select: { amountPaise: true, isRefund: true } },
            },
          });
          balancePaise = Number(folioBalance(full.lines, full.payments));
          // Net of reversals: a night reversed by an early departure or a transfer
          // is not billed, and a re-posted correction is.
          roomChargedPaise = Number(
            activeLines(full.lines).reduce((sum, l) => (l.type === "ROOM" ? sum + BigInt(l.amountPaise) : sum), 0n),
          );
        } else {
          // No folio — a booking that never checked in. Fall back to the snapshot.
          balancePaise = priceReservation({
            ratePaise: r.ratePaise, nights: effectiveNights, discountPaise: r.discountPaise,
            extraBedPaise: r.extraBedPaise, otherChargesPaise: r.otherChargesPaise,
            taxPaise: r.taxPaise, advancePaise: r.advancePaise,
          }).balancePaise;
          roomChargedPaise = r.ratePaise * effectiveNights;
        }

        // Deferring an unsettled balance is an elevated, permissioned act (AC-16/17).
        // A stay on company credit leaves with its balance due: the company pays later
        // and the balance shows under Reports → Company dues (client, 23 Nov 2026).
        if (balancePaise > 0 && !r.corporateId && (!defer || !hasPermission(user, "folio:defer"))) {
          throw new DomainError(ErrorCode.BALANCE_UNSETTLED, undefined, { details: { balancePaise } });
        }

        // A stay that was never BILLED also walks out clean, because its balance is
        // exactly 0 — the gate above only catches money still OWED. A booking saved
        // with no room rate (common on hand-entered OTA stays, where the tariff and
        // the prepaid amount are both meant to be typed in) therefore posts ₹0
        // room-nights, settles to ₹0 and checks out silently: the revenue is lost
        // and the occupied night drags ADR/RevPAR down. So an unbilled stay is
        // blocked on the same terms as an unsettled one — overridable with
        // `folio:defer`, because a genuinely complimentary stay is a real thing and
        // should be a deliberate, permissioned act rather than an accident.
        if (roomChargedPaise <= 0 && (!defer || !hasPermission(user, "folio:defer"))) {
          throw new DomainError(ErrorCode.NOTHING_BILLED, undefined, { details: { ratePaise: r.ratePaise } });
        }

        // Compare-and-swap: only flip if the status is still what we observed, so a
        // concurrent check-out can't re-run the effects (duplicate GuestCheckedOut →
        // duplicate receipts/invoices downstream).
        const flipped = await tx.reservation.updateMany({
          where: { id: r.id, status: r.status as never },
          data: { status: "CHECKED_OUT", checkOutAt: new Date() },
        });
        if (flipped.count !== 1) {
          throw new DomainError(ErrorCode.CONFLICT, "This booking is no longer available to check out.");
        }

        // Record the real stay length whenever it differs from the booking — an early
        // departure (shorter) OR an overstay billed through today (longer). For an early
        // departure also shrink the allocation so the freed nights are sellable again; an
        // overstay's allocation was kept current by the night audit, so it isn't widened
        // here (which could clash with a room since re-let) — the guest is leaving now.
        if (effectiveCheckOut.getTime() !== r.checkOutDate.getTime()) {
          await tx.reservation.updateMany({
            where: { id: r.id },
            data: { checkOutDate: effectiveCheckOut, nights: effectiveNights },
          });
          if (isEarly) {
            // Cut only the segments that run past the departure; a segment that would
            // only have started later (a move planned for after today) never happened.
            // Finished segments (an old room after a move) are left as they are.
            const plan = earlyCheckoutPlan(r.allocations, effectiveCheckOut);
            if (plan.shorten.length) await tx.roomAllocation.updateMany({ where: { id: { in: plan.shorten.map((a) => a.id) } }, data: { endDate: effectiveCheckOut } });
            if (plan.remove.length) await tx.roomAllocation.deleteMany({ where: { id: { in: plan.remove.map((a) => a.id) } } });
          }
        }

        // Left on the day they arrived: the night stays billed (minimum one night),
        // but the room is empty tonight, so it goes back on sale. The allocation is
        // ended at today — on the arrival day that is an empty [today, today) range,
        // which overlaps nothing — and the row is kept as the record of the room used.
        if (!asBooked && leavesOnArrivalDay(r.checkInDate, todayDate)) {
          await tx.roomAllocation.updateMany({
            where: { reservationId: r.id, startDate: { lte: todayDate }, endDate: { gt: todayDate } },
            data: { endDate: todayDate },
          });
        }

        // Only the room(s) the guest leaves from go to housekeeping — after a mid-stay
        // move the old room may already hold another guest.
        const removed = new Set(isEarly ? earlyCheckoutPlan(r.allocations, effectiveCheckOut).remove.map((a) => a.id) : []);
        const remaining = r.allocations
          .filter((a) => !removed.has(a.id))
          .map((a) => (isEarly && a.endDate.getTime() > effectiveCheckOut.getTime() ? { ...a, endDate: effectiveCheckOut } : a));
        const leavingFrom = tailAllocations(remaining, isEarly ? effectiveCheckOut : r.checkOutDate).map((a) => a.roomId);
        await freeRooms(tx as unknown as RoomStatusTx, r, "HOUSEKEEPING", "check-out", leavingFrom);
        await emitEvent(tx, {
          type: "GuestCheckedOut",
          aggregateId: r.id,
          propertyId: r.propertyId,
          payload: { code: r.code, deferred: balancePaise > 0 },
        });
        await writeAudit(tx, {
          action: "reservation:check-out",
          entityType: "Reservation",
          entityId: r.id,
          propertyId: r.propertyId,
          before: { status: r.status },
          after: { status: "CHECKED_OUT", deferredBalancePaise: balancePaise > 0 ? balancePaise : 0 },
        });
        return { id: r.id, status: "CHECKED_OUT" };
      // Check-out can post many un-accrued room-nights at once (a long stay whose
      // night audit hadn't caught up), plus reversals — same write volume as
      // check-in, so give it the same enlarged timeout rather than the 5s default.
      }, { maxWait: 10_000, timeout: 30_000 }),
    );

    // After the check-out commits, raise the GST tax invoice for the completed
    // stay (room-nights are now posted). Best-effort + idempotent — a failure
    // here never fails the check-out; the manual folio button remains available.
    await autoIssueInvoiceOnCheckout(r.id);
    return result;
  });
}

/**
 * Undo a no-show (NO_SHOW → CONFIRMED). The night audit may have marked a guest a
 * no-show who actually arrived (late / after midnight) or whom a busy front desk
 * hadn't checked in yet. This reactivates the booking so it can be checked in; the
 * room was released at no-show, so reception re-assigns a room before check-in.
 */
export async function reactivateNoShow(input: unknown): Promise<Result<LifecycleResult>> {
  return toResult(async () => {
    const { reservationId } = checkInSchema.parse(input);
    const user = await requireUser();
    const client = reservationDb(user);
    const r = await client.reservation.findFirst({ where: { id: reservationId }, select: { id: true, status: true, propertyId: true, code: true } });
    if (!r) throw new NotFoundError("Reservation not found.");
    authorize(user, "reservation:modify", r.propertyId);
    if (!canTransition(r.status as never, "CONFIRMED")) throw new DomainError(ErrorCode.ILLEGAL_TRANSITION);

    return withReservationContext(user, () =>
      client.$transaction(async (tx) => {
        const flipped = await tx.reservation.updateMany({ where: { id: r.id, status: r.status as never }, data: { status: "CONFIRMED" } });
        if (flipped.count !== 1) throw new DomainError(ErrorCode.CONFLICT, "This booking is no longer a no-show.");
        await emitEvent(tx, { type: "ReservationModified", aggregateId: r.id, propertyId: r.propertyId, payload: { code: r.code, from: "NO_SHOW", to: "CONFIRMED", reason: "guest arrived — no-show undone" } });
        await writeAudit(tx, { action: "reservation:reactivate", entityType: "Reservation", entityId: r.id, propertyId: r.propertyId, before: { status: "NO_SHOW" }, after: { status: "CONFIRMED" } });
        return { id: r.id, status: "CONFIRMED" };
      }),
    );
  });
}

/** The tx capabilities `freeRooms` needs — structural, like `EventCapableTx`. */
type RoomStatusTx = EventCapableTx & {
  room: {
    updateMany(args: {
      where: { id: { in: string[] } };
      data: { status: "VACANT" | "OCCUPIED" | "HOUSEKEEPING" };
    }): Promise<{ count: number }>;
  };
};

/** Set the booking's rooms (or just `onlyRoomIds`) to `status` and emit RoomStatusChanged for each. */
async function freeRooms(
  tx: RoomStatusTx,
  r: LoadedReservation,
  status: "VACANT" | "OCCUPIED" | "HOUSEKEEPING",
  reason: string,
  onlyRoomIds?: string[],
): Promise<void> {
  const roomIds = [...new Set(onlyRoomIds ?? r.allocations.map((a) => a.roomId))];
  if (roomIds.length === 0) return;
  await tx.room.updateMany({ where: { id: { in: roomIds } }, data: { status } });
  for (const roomId of roomIds) {
    await emitEvent(tx, {
      type: "RoomStatusChanged",
      aggregateId: roomId,
      propertyId: r.propertyId,
      payload: { to: status, reason },
    });
  }
}

/** UTC yyyy-mm-dd key for comparing `@db.Date` business dates. */
function dateKey(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** Each night's business date for a stay: check-in (inclusive) → check-out (exclusive). */
function stayNightDates(checkIn: Date, checkOut: Date): Date[] {
  const dates: Date[] = [];
  const d = new Date(Date.UTC(checkIn.getUTCFullYear(), checkIn.getUTCMonth(), checkIn.getUTCDate()));
  const end = new Date(Date.UTC(checkOut.getUTCFullYear(), checkOut.getUTCMonth(), checkOut.getUTCDate()));
  while (d < end) {
    dates.push(new Date(d));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return dates;
}
