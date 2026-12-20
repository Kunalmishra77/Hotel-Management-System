"use server";

/**
 * Correct the channel of an extension's nights after the fact (client, 17 Nov
 * 2026 — Anand Agarwal: first night on MakeMyTrip, the extra night agreed
 * direct, but the extension was saved under the wrong channel). The nights'
 * channel drives revenue-by-source and which bill they go on (OTA bill vs the
 * guest's direct bill), both derived from StayExtension, so nothing else moves.
 */
import { z } from "zod";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { authorize } from "@/lib/permissions";
import { writeAudit } from "@/lib/audit";
import { emitEvent } from "@/lib/events";
import { NotFoundError } from "@/lib/errors";
import { toResult, type Result } from "@/lib/result";
import { reservationDb, withReservationContext } from "./internal";
import { tailAllocations } from "./domain/allocations";
import { findFreeRooms, freeRoomIdsFor, type RoomFinder } from "./availability";
import { findExtensionBlockers, type BlockerFinder, type ExtensionBlocker } from "./extension-blockers";

const SOURCES = [
  "DIRECT", "WEBSITE", "PHONE", "WALK_IN",
  "AIRBNB", "BOOKING_COM", "AGODA", "MAKEMYTRIP", "GOIBIBO", "EXPEDIA",
  "CORPORATE", "TRAVEL_AGENT",
] as const;

const changeExtensionSourceSchema = z.object({
  reservationId: z.string().min(1),
  /** The extension's first added night, YYYY-MM-DD — identifies it on the booking. */
  fromDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  source: z.enum(SOURCES),
});

export async function changeExtensionSource(input: unknown): Promise<Result<{ updated: number }>> {
  return toResult(async () => {
    const data = changeExtensionSourceSchema.parse(input);
    const user = await requireUser();
    const client = reservationDb(user);
    const r = await client.reservation.findFirst({ where: { id: data.reservationId }, select: { id: true, propertyId: true } });
    if (!r) throw new NotFoundError("Reservation not found.");
    authorize(user, "reservation:modify", r.propertyId);
    const fromDate = new Date(`${data.fromDate}T00:00:00.000Z`);

    return withReservationContext(user, () =>
      client.$transaction(async (tx) => {
        const ext = await tx.stayExtension.findMany({ where: { reservationId: r.id, fromDate }, select: { id: true, source: true } });
        if (ext.length === 0) throw new NotFoundError("Extension not found.");
        await tx.stayExtension.updateMany({ where: { id: { in: ext.map((e) => e.id) } }, data: { source: data.source } });
        await emitEvent(tx, { type: "ReservationModified", aggregateId: r.id, propertyId: r.propertyId, payload: { extensionFrom: data.fromDate, extensionSource: data.source } });
        await writeAudit(tx, {
          action: "reservation:extension-source", entityType: "Reservation", entityId: r.id, propertyId: r.propertyId,
          before: { fromDate: data.fromDate, source: ext[0]!.source }, after: { fromDate: data.fromDate, source: data.source },
        });
        revalidatePath(`/bookings/${r.id}`);
        return { updated: ext.length };
      }),
    );
  });
}

// ── Extend-stay options (03 FR-EX-2, client 20 Dec 2026) ─────────────────────

const extensionOptionsSchema = z.object({
  reservationId: z.string().min(1),
  newCheckOutDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

export type ExtensionOptions = {
  /** The room(s) the guest is in at check-out. */
  roomLabel: string;
  /** True when the current room is free for the added nights — the normal extend works. */
  currentRoomFree: boolean;
  /** Who holds the current room for the added nights (empty when free). */
  blockers: ExtensionBlocker[];
  /** Other rooms free for the added nights — offered when the current one isn't (single-room bookings). */
  freeRooms: Array<{ id: string; number: string; categoryName: string }>;
  /** Several rooms on this booking: extend-into-another-room isn't offered. */
  isGroup: boolean;
};

/**
 * Read-only: can this stay be extended to `newCheckOutDate` in its room, and if
 * not, who is in the way and which rooms are free instead? Drives the Extend
 * card so reception sees the answer before pressing the button.
 */
export async function getExtensionOptions(input: unknown): Promise<Result<ExtensionOptions>> {
  return toResult(async () => {
    const data = extensionOptionsSchema.parse(input);
    const user = await requireUser();
    const client = reservationDb(user);
    const r = await client.reservation.findFirst({
      where: { id: data.reservationId },
      select: {
        id: true, propertyId: true, checkOutDate: true,
        allocations: { select: { id: true, roomId: true, startDate: true, endDate: true, room: { select: { number: true } } } },
      },
    });
    if (!r) throw new NotFoundError("Reservation not found.");
    authorize(user, "reservation:view", r.propertyId);
    const to = new Date(`${data.newCheckOutDate}T00:00:00.000Z`);
    const tail = tailAllocations(r.allocations, r.checkOutDate);
    const roomIds = tail.map((a) => a.roomId);
    const roomLabel = tail.map((a) => a.room?.number).filter(Boolean).join(", ");
    const empty: ExtensionOptions = { roomLabel, currentRoomFree: true, blockers: [], freeRooms: [], isGroup: tail.length > 1 };
    if (roomIds.length === 0 || to.getTime() <= r.checkOutDate.getTime()) return empty;

    const free = await freeRoomIdsFor(client as unknown as RoomFinder, r.propertyId, roomIds, r.checkOutDate, to);
    const blocked = roomIds.filter((id) => !free.has(id));
    if (blocked.length === 0) return empty;

    const blockers = await findExtensionBlockers(client as unknown as BlockerFinder, {
      roomIds: blocked, reservationId: r.id, from: r.checkOutDate, to,
    });
    const freeRooms = tail.length === 1
      ? (await findFreeRooms(client as unknown as RoomFinder, { propertyId: r.propertyId, checkInDate: r.checkOutDate, checkOutDate: to }))
          .filter((room) => !roomIds.includes(room.id))
          .map((room) => ({ id: room.id, number: room.number, categoryName: room.categoryName }))
      : [];
    return { ...empty, currentRoomFree: false, blockers, freeRooms };
  });
}
