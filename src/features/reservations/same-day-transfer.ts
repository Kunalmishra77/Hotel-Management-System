/**
 * Same-day property transfer (03, client 7 Dec 2026 — Satyam Sahay BK-QBJJQOH1:
 * "guest arrived in the morning at D-1/3, bring him to D-1/17 — folio same,
 * billing should not be separate, just transfer").
 *
 * A guest moved on the day they checked in has stayed ZERO nights at the origin,
 * so there is nothing for the origin to bill: the whole stay is a supply of the
 * destination (its own GSTIN). Splitting into two bookings would leave the origin
 * with a ₹0 checked-out stay and the guest with two bills. Instead the SAME booking
 * moves — same code, same folio, same payments/advance — exactly like a
 * before-arrival relocate, except the guest stays IN_HOUSE:
 *   • the booked room nights posted at check-in are reversed and re-posted at the
 *     destination (its state / the agreed rate), append-only (business-rules §7);
 *   • the origin room goes to HOUSEKEEPING, the destination room to OCCUPIED;
 *   • the booking's satellite rows follow so property-scoped screens find them.
 * Runs inside the caller's SERIALIZABLE transaction.
 */
import type { Prisma } from "@prisma/client";
import { writeAudit } from "@/lib/audit";
import { emitEvent } from "@/lib/events";
import { DomainError, ErrorCode } from "@/lib/errors";
import {
  ensureFolio,
  postRoomChargesTx,
  activeLines,
  nextRoomRevision,
  type BillingBulkTx,
} from "@/features/billing";
import { freeRoomIdsFor, type RoomFinder } from "./availability";

const dateKey = (d: Date): string => d.toISOString().slice(0, 10);

export type SameDayTransferInput = {
  reservationId: string;
  code: string;
  fromPropertyId: string;
  fromRoomId: string;
  folioId: string | null;
  checkInDate: Date;
  toPropertyId: string;
  toPropertyState: string;
  toRoomId: string;
  newCheckOut: Date;
  nights: number;
  ratePaise: number;
  previousRatePaise: number;
  userId: string;
};

function nightDates(from: Date, to: Date): Date[] {
  const out: Date[] = [];
  for (let t = Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate()); t < to.getTime(); t += 86_400_000) out.push(new Date(t));
  return out;
}

/** The scoped client's tx is nominally different from Prisma's; callers cast (see billing/index). */
type Tx = Prisma.TransactionClient;

export async function sameDayTransferTx(tx: Tx, i: SameDayTransferInput): Promise<void> {
  const free = await freeRoomIdsFor(tx as unknown as RoomFinder, i.toPropertyId, [i.toRoomId], i.checkInDate, i.newCheckOut);
  if (!free.has(i.toRoomId)) throw new DomainError(ErrorCode.ROOM_UNAVAILABLE);

  const folioId = i.folioId ?? (await ensureFolio(tx as never, { reservationId: i.reservationId, propertyId: i.fromPropertyId }));
  // A bill already issued carries the origin's GSTIN + number — moving the folio
  // under it would make that bill wrong. Not expected on the arrival day.
  const issued = await tx.invoice.count({ where: { folioId, supersededById: null } });
  if (issued > 0) {
    throw new DomainError(ErrorCode.VALIDATION_FAILED, "Folio already invoiced.", {
      publicMessage: "A bill has already been made for this stay, so it can't be moved to another property.",
    });
  }

  const moved = await tx.reservation.updateMany({
    where: { id: i.reservationId, status: "IN_HOUSE" },
    data: { propertyId: i.toPropertyId, checkOutDate: i.newCheckOut, nights: i.nights, ratePaise: i.ratePaise },
  });
  if (moved.count !== 1) throw new DomainError(ErrorCode.CONFLICT, "This booking is no longer available to transfer.");

  await tx.roomAllocation.deleteMany({ where: { reservationId: i.reservationId } });
  await tx.roomAllocation.create({
    data: { propertyId: i.toPropertyId, reservationId: i.reservationId, roomId: i.toRoomId, startDate: i.checkInDate, endDate: i.newCheckOut },
  });
  await tx.folio.updateMany({ where: { id: folioId }, data: { propertyId: i.toPropertyId } });
  // Satellite rows that property-scoped screens look up by property. Payments keep
  // the property that actually received the money (collections by property).
  const follow = { where: { reservationId: i.reservationId }, data: { propertyId: i.toPropertyId } };
  await tx.cForm.updateMany(follow);
  await tx.registrationCard.updateMany(follow);
  await tx.reservationGuest.updateMany(follow);
  await tx.stayExtension.updateMany(follow);
  await tx.guestRequest.updateMany(follow);
  await tx.addOnRequest.updateMany(follow);

  // Re-bill the stay at the destination: reverse the room nights posted at the
  // origin's check-in, post every booked night at the destination.
  const lines = await tx.folioLine.findMany({
    where: { folioId },
    select: { id: true, type: true, description: true, unitPaise: true, amountPaise: true, taxRateBps: true, cgstPaise: true, sgstPaise: true, igstPaise: true, hsnSac: true, placeOfSupplyState: true, businessDate: true, revision: true, reversalOfId: true },
  });
  const rooms = activeLines(lines).filter((l) => l.type === "ROOM");
  if (rooms.length) {
    await tx.folioLine.createMany({
      data: rooms.map((l) => ({
        folioId, type: "REVERSAL" as const,
        description: `Reversal: ${l.description} (moved to another property on arrival day)`,
        quantity: 1, unitPaise: -l.unitPaise, amountPaise: -l.amountPaise,
        taxRateBps: l.taxRateBps, cgstPaise: -l.cgstPaise, sgstPaise: -l.sgstPaise, igstPaise: -l.igstPaise,
        hsnSac: l.hsnSac, placeOfSupplyState: l.placeOfSupplyState,
        businessDate: new Date(), reversalOfId: l.id, postedById: i.userId,
      })),
    });
  }
  if (i.ratePaise > 0) {
    await postRoomChargesTx(tx as unknown as BillingBulkTx, nightDates(i.checkInDate, i.newCheckOut).map((bd) => ({
      folioId, propertyId: i.toPropertyId, propertyState: i.toPropertyState,
      ratePaise: i.ratePaise, businessDate: bd, revision: nextRoomRevision(lines, bd), postedById: i.userId,
    })));
  }

  await tx.room.updateMany({ where: { id: i.fromRoomId }, data: { status: "HOUSEKEEPING" } });
  await emitEvent(tx, { type: "RoomStatusChanged", aggregateId: i.fromRoomId, propertyId: i.fromPropertyId, payload: { to: "HOUSEKEEPING", reason: "transfer-out" } });
  await tx.room.updateMany({ where: { id: i.toRoomId }, data: { status: "OCCUPIED" } });
  await emitEvent(tx, { type: "RoomStatusChanged", aggregateId: i.toRoomId, propertyId: i.toPropertyId, payload: { to: "OCCUPIED", reason: "transfer-in", reservationId: i.reservationId } });
  await emitEvent(tx, { type: "ReservationModified", aggregateId: i.reservationId, propertyId: i.toPropertyId, payload: { code: i.code, transferredFromPropertyId: i.fromPropertyId, toRoomId: i.toRoomId, sameDay: true } });
  await writeAudit(tx, {
    action: "reservation:transfer", entityType: "Reservation", entityId: i.reservationId, propertyId: i.toPropertyId,
    before: { propertyId: i.fromPropertyId, roomId: i.fromRoomId, ratePaise: i.previousRatePaise },
    after: { propertyId: i.toPropertyId, roomId: i.toRoomId, checkOutDate: dateKey(i.newCheckOut), ratePaise: i.ratePaise, sameDay: true },
  });
}
