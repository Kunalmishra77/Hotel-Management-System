"use server";

/**
 * Undo a mistaken check-out (spec 03 FR-UC-1, client 13 Dec 2026). The guest is
 * still staying, so the SAME booking and folio go back to In-house: the room is
 * held again up to the booked check-out date and marked Occupied. To keep the guest
 * longer, staff then use "Extend stay", which checks the room is free and bills the
 * extra nights. Nothing on the folio is deleted (append-only); a bill already
 * issued at check-out is corrected later with "Correct bill".
 */
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { authorize } from "@/lib/permissions";
import { writeAudit } from "@/lib/audit";
import { emitEvent } from "@/lib/events";
import { DomainError, ErrorCode, NotFoundError } from "@/lib/errors";
import { toResult, type Result } from "@/lib/result";
import { canUndoCheckOut } from "./domain/transitions";
import { reservationDb, withReservationContext } from "./internal";

const undoCheckOutSchema = z.object({ reservationId: z.string().min(1) });

export async function undoCheckOut(input: unknown): Promise<Result<{ id: string; status: "IN_HOUSE" }>> {
  return toResult(async () => {
    const { reservationId } = undoCheckOutSchema.parse(input);
    const user = await requireUser();
    const client = reservationDb(user);
    const r = await client.reservation.findFirst({
      where: { id: reservationId },
      select: {
        id: true, code: true, status: true, propertyId: true, checkOutAt: true, checkOutDate: true,
        allocations: { select: { id: true, roomId: true, startDate: true, endDate: true }, orderBy: { startDate: "asc" } },
      },
    });
    if (!r) throw new NotFoundError("Reservation not found.");
    authorize(user, "checkout:perform", r.propertyId);
    if (!canUndoCheckOut(r.status, r.checkOutAt)) {
      const msg = "Only a check-out from the last 24 hours can be undone.";
      throw new DomainError(ErrorCode.ILLEGAL_TRANSITION, msg, { publicMessage: msg });
    }
    // The room the guest was last in — after a mid-stay move, the final segment.
    const tail = r.allocations[r.allocations.length - 1];
    if (!tail) {
      const msg = "This booking has no room to return to.";
      throw new DomainError(ErrorCode.VALIDATION_FAILED, msg, { publicMessage: msg });
    }

    return withReservationContext(user, () =>
      client.$transaction(async (tx) => {
        const flipped = await tx.reservation.updateMany({
          where: { id: r.id, status: "CHECKED_OUT" },
          data: { status: "IN_HOUSE", checkOutAt: null },
        });
        if (flipped.count !== 1) throw new DomainError(ErrorCode.CONFLICT, "This booking is no longer checked out.");

        // A same-day check-out ended the allocation at the check-out day to free the
        // night; hold it again to the booked check-out. If the room was sold to
        // someone else for that night, the no-overlap constraint refuses and we say so.
        if (tail.endDate.getTime() < r.checkOutDate.getTime()) {
          try {
            await tx.roomAllocation.updateMany({ where: { id: tail.id }, data: { endDate: r.checkOutDate } });
          } catch {
            const msg = "The room has been given to another guest for tonight — move this guest to a free room after undoing, or cancel the other booking first.";
            throw new DomainError(ErrorCode.CONFLICT, msg, { publicMessage: msg });
          }
        }

        await tx.room.updateMany({ where: { id: { in: [tail.roomId] } }, data: { status: "OCCUPIED" } });
        await emitEvent(tx, { type: "RoomStatusChanged", aggregateId: tail.roomId, propertyId: r.propertyId, payload: { to: "OCCUPIED", reason: "check-out undone" } });
        await emitEvent(tx, { type: "ReservationModified", aggregateId: r.id, propertyId: r.propertyId, payload: { code: r.code, from: "CHECKED_OUT", to: "IN_HOUSE", reason: "check-out undone — guest still staying" } });
        await writeAudit(tx, {
          action: "reservation:undo-check-out",
          entityType: "Reservation",
          entityId: r.id,
          propertyId: r.propertyId,
          before: { status: "CHECKED_OUT", checkOutAt: r.checkOutAt?.toISOString() ?? null },
          after: { status: "IN_HOUSE" },
        });
        return { id: r.id, status: "IN_HOUSE" as const };
      }),
    );
  });
}
