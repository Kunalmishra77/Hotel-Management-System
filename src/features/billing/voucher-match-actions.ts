"use server";

/**
 * "Match bill to voucher" — 06 FR-VM-1 (client, 31 Dec 2026).
 * zod → requireUser → authorize (folio:charge) → one transaction (reversals,
 * re-posted nights, paise top-up) → event + audit → restate past days → the
 * checked-out stay's bill gets its next revision (same number, same date).
 * Append-only throughout: nothing posted is edited or deleted.
 */
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { authorize } from "@/lib/permissions";
import { writeAudit } from "@/lib/audit";
import { emitEvent } from "@/lib/events";
import { DomainError, ErrorCode, NotFoundError } from "@/lib/errors";
import { toResult, type Result } from "@/lib/result";
import { gstBpsForCharge, hsnSacForCharge } from "@/lib/constants/gst";
import { getOtaVoucher } from "@/features/reservations/queries";
import { computeGst, placeOfSupply } from "./domain/gst";
import { dateKey, nextRoomRevision } from "./domain/reversal";
import { partOfSource, type PartContext } from "./domain/bill-parts";
import { folioBalance } from "./domain/balance";
import { paiseAdjustmentsToReverse, paymentTopUpPaise, planVoucherMatch, voucherLines } from "./domain/voucher-match";
import { billingDb, loadFolioContext, withBillingContext } from "./internal";
import { autoIssueInvoiceOnCheckout } from "./invoice-checkout";

const schema = z.object({ reservationId: z.string().min(1) });

export type VoucherMatchResult = {
  changed: boolean;
  nightsRepriced: number;
  roundOffsReversed: number;
  topUpPaise: number;
  billedGrossPaise: number;
  bills: { number: string; revision: number; totalPaise: number }[];
};

const fail = (msg: string): never => {
  throw new DomainError(ErrorCode.VALIDATION_FAILED, msg, { publicMessage: msg });
};
const inr = (p: number) => `₹${(p / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export async function matchBillToVoucher(input: unknown): Promise<Result<VoucherMatchResult>> {
  return toResult(async () => {
    const data = schema.parse(input);
    const user = await requireUser();
    const voucher = await getOtaVoucher(user, data.reservationId);
    if (!voucher) throw new NotFoundError("No OTA voucher is attached to this stay.");
    const client = billingDb(user);
    const folio = await client.folio.findFirst({
      where: { reservationId: data.reservationId },
      select: {
        id: true,
        lines: {
          select: { id: true, type: true, description: true, quantity: true, unitPaise: true, amountPaise: true, taxRateBps: true, cgstPaise: true, sgstPaise: true, igstPaise: true, hsnSac: true, placeOfSupplyState: true, reversalOfId: true, businessDate: true, revision: true },
        },
        payments: { select: { id: true, mode: true, amountPaise: true, isRefund: true, receivedAt: true, reference: true } },
        reservation: { select: { status: true, source: true, extensions: { select: { fromDate: true, toDate: true, source: true } } } },
      },
    });
    if (!folio) throw new NotFoundError("This stay has no bill yet.");
    const ctx = await loadFolioContext(client, folio.id);
    if (!ctx) throw new NotFoundError("Folio not found.");
    authorize(user, "folio:charge", ctx.propertyId);

    const partCtx: PartContext = { bookingSource: folio.reservation?.source ?? null, extensions: folio.reservation?.extensions ?? [] };
    const { nights: otaNights, roundOffs } = voucherLines(folio.lines, partCtx, voucher.source);
    const ota = [...otaNights, ...roundOffs];
    const gst = (l: { cgstPaise: number; sgstPaise: number; igstPaise: number }) => l.cgstPaise + l.sgstPaise + l.igstPaise;
    const plan = planVoucherMatch({
      nights: otaNights.map((l) => ({ id: l.id, businessDate: l.businessDate, quantity: l.quantity, unitPaise: l.unitPaise, amountPaise: Number(l.amountPaise), gstPaise: gst(l) })),
      roundOffs: roundOffs.map((l) => ({ id: l.id, grossPaise: Number(l.amountPaise) + gst(l) })),
      voucher,
      gstBpsFor: (unit) => gstBpsForCharge("ROOM", unit),
    });
    if ("error" in plan) fail(plan.error);
    const p = plan as Exclude<typeof plan, { error: string }>;
    if (!p.exact) {
      fail(`The voucher's room charges (${inr(voucher.roomChargesPaise)}) with GST come to ${inr(p.projectedGrossPaise)}, but the voucher says ${inr(voucher.grossPaise)}. Check the voucher, or use Fix room rate.`);
    }

    const balanceBefore = Number(folioBalance(folio.lines, folio.payments));
    const otaPayment = folio.payments.filter((x) => !x.isRefund).sort((a, b) => a.receivedAt.getTime() - b.receivedAt.getTime())[0];
    // Paise typed by hand to close the old mismatch become an overpayment once the
    // bill matches: reverse them (append-only CORRECTION rows), then top up the rest.
    const corrected = new Set(folio.payments.filter((x) => x.isRefund && x.reference?.startsWith("CORRECTION:")).map((x) => x.reference?.slice(11).split(" ")[0]));
    const tiny = folio.payments.filter((x) => !x.isRefund && x.id !== otaPayment?.id && !corrected.has(x.id));
    const reversePayIds = paiseAdjustmentsToReverse(balanceBefore + p.deltaPaise, tiny.map((x) => ({ id: x.id, amountPaise: Number(x.amountPaise), reference: x.reference })));
    const reversePays = tiny.filter((x) => reversePayIds.includes(x.id));
    const reversedPaise = reversePays.reduce((s, x) => s + Number(x.amountPaise), 0);
    const topUp = paymentTopUpPaise(balanceBefore + p.deltaPaise + reversedPaise);
    const repriceById = new Map(p.reprice.map((r) => [r.id, r.unitPaise]));
    const toReverse = ota.filter((l) => repriceById.has(l.id) || p.reverseRoundOff.includes(l.id));
    const pos = placeOfSupply("ROOM", ctx.propertyState, ctx.billToState);

    if (toReverse.length > 0 || topUp || reversePays.length > 0) {
      await withBillingContext(user, () =>
        client.$transaction(async (tx) => {
          if (toReverse.length) {
            await tx.folioLine.createMany({
              data: toReverse.map((l) => ({
                folioId: folio.id, type: "REVERSAL" as const,
                description: `Reversal: ${l.description} (matched to ${voucher.channelRef})`,
                quantity: 1, unitPaise: -l.unitPaise, amountPaise: -l.amountPaise,
                taxRateBps: l.taxRateBps, cgstPaise: -l.cgstPaise, sgstPaise: -l.sgstPaise, igstPaise: -l.igstPaise,
                hsnSac: l.hsnSac, placeOfSupplyState: l.placeOfSupplyState,
                businessDate: new Date(), reversalOfId: l.id, postedById: user.userId,
              })),
            });
          }
          const nights = ota.filter((l) => repriceById.has(l.id));
          if (nights.length) {
            await tx.folioLine.createMany({
              data: nights.map((l) => {
                const unit = repriceById.get(l.id) ?? 0;
                const bps = gstBpsForCharge("ROOM", unit);
                const g = computeGst(unit, bps, ctx.propertyState, pos);
                const base = (l.description || "Room").split(" · ")[0] || "Room";
                return {
                  folioId: folio.id, type: "ROOM" as const, description: `${base} · night (as per voucher)`,
                  quantity: 1, unitPaise: unit, amountPaise: BigInt(unit), taxRateBps: bps,
                  cgstPaise: g.cgstPaise, sgstPaise: g.sgstPaise, igstPaise: g.igstPaise,
                  hsnSac: hsnSacForCharge("ROOM"), placeOfSupplyState: pos,
                  businessDate: l.businessDate, revision: nextRoomRevision(folio.lines, l.businessDate), postedById: user.userId,
                };
              }),
            });
          }
          for (const x of reversePays) {
            await tx.payment.create({
              data: {
                propertyId: ctx.propertyId, folioId: folio.id, mode: x.mode, amountPaise: x.amountPaise,
                reference: `CORRECTION:${x.id} paise adjustment — bill matched to voucher ${voucher.channelRef}`.slice(0, 190),
                isRefund: true, receivedAt: x.receivedAt, receivedById: user.userId,
              },
            });
            await emitEvent(tx, { type: "PaymentCorrected", aggregateId: folio.id, propertyId: ctx.propertyId, payload: { folioId: folio.id, paymentId: x.id, newPaymentId: null, from: { mode: x.mode, amountPaise: Number(x.amountPaise) }, to: null, voucherMatch: true } });
          }
          if (topUp) {
            // The guest paid the OTA the voucher amount; the typed payment was a few paise short.
            await tx.payment.create({
              data: {
                propertyId: ctx.propertyId, folioId: folio.id, mode: otaPayment?.mode ?? "ONLINE", amountPaise: BigInt(topUp),
                reference: `${voucher.channelRef} voucher difference`, isRefund: false, receivedById: user.userId,
                ...(otaPayment ? { receivedAt: otaPayment.receivedAt } : {}),
              },
            });
            await emitEvent(tx, { type: "PaymentReceived", aggregateId: folio.id, propertyId: ctx.propertyId, payload: { folioId: folio.id, tenders: [{ mode: otaPayment?.mode ?? "ONLINE", amountPaise: topUp }], voucherMatch: true } });
          }
          await emitEvent(tx, {
            type: "FolioCharged", aggregateId: folio.id, propertyId: ctx.propertyId,
            payload: { type: "ROOM", voucherMatched: voucher.channelRef, nights: nights.length, deltaPaise: p.deltaPaise },
          });
          await writeAudit(tx, {
            action: "folio:correct-rate", entityType: "Folio", entityId: folio.id, propertyId: ctx.propertyId,
            reason: `matched to OTA voucher ${voucher.channelRef}`,
            after: { voucherGrossPaise: voucher.grossPaise, nightsRepriced: nights.length, roundOffsReversed: p.reverseRoundOff.length, topUpPaise: topUp ?? 0, paiseAdjustmentsReversed: reversedPaise, nights: nights.map((l) => dateKey(l.businessDate)) },
          });
        }),
      );
      const dates = ota.filter((l) => repriceById.has(l.id)).map((l) => l.businessDate);
      if (dates.length) {
        const { restatePastSnapshots } = await import("@/features/analytics/night-audit");
        await restatePastSnapshots(ctx.propertyId, dates, `Room charges matched to OTA voucher ${voucher.channelRef}`);
      }
      // A checked-out stay's bill follows at once (next revision, same number + date);
      // an in-house stay's bill is made at check-out from these lines.
      if (folio.reservation?.status === "CHECKED_OUT") await autoIssueInvoiceOnCheckout(data.reservationId);
    }

    const bills = await client.invoice.findMany({
      where: { folioId: folio.id, supersededById: null, type: "TAX_INVOICE", OR: [{ billPart: partOfSource(voucher.source) }, { billPart: null }] },
      select: { number: true, revision: true, totalPaise: true },
      orderBy: { issuedAt: "asc" },
    });
    return {
      changed: toReverse.length > 0 || !!topUp || reversePays.length > 0,
      nightsRepriced: p.reprice.length,
      roundOffsReversed: p.reverseRoundOff.length,
      topUpPaise: topUp ?? 0,
      billedGrossPaise: p.projectedGrossPaise,
      bills: bills.map((b) => ({ number: b.number, revision: b.revision, totalPaise: Number(b.totalPaise) })),
    };
  });
}
