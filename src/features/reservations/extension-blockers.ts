/**
 * Why can't this stay be extended in its room? (03 FR-EX-2, client 20 Dec 2026)
 *
 * "Room 2F-2 isn't free for the added nights" left reception stuck: the move
 * action refuses too ("no remaining nights — extend first"), and nothing said
 * WHICH booking held the room. These helpers name the blockers (other bookings'
 * allocations and maintenance blocks overlapping the added nights) so the error
 * and the Extend card can point straight at them. NOT a "use server" module.
 */
import { overlapWhere } from "./internal";

export type ExtensionBlocker =
  | { kind: "booking"; roomNumber: string; reservationId: string; code: string; guestName: string; from: string; to: string }
  | { kind: "block"; roomNumber: string; reason: string; from: string; to: string };

/** Minimum client shape (scoped client or tx) — Prisma overloads need the cast at call sites. */
export type BlockerFinder = {
  roomAllocation: {
    findMany(args: Record<string, unknown>): Promise<Array<{
      startDate: Date; endDate: Date;
      room: { number: string };
      reservation: { id: string; code: string; guest: { fullName: string } | null };
    }>>;
  };
  roomBlock: {
    findMany(args: Record<string, unknown>): Promise<Array<{ startDate: Date; endDate: Date; reason: string; room: { number: string } }>>;
  };
};

const ymd = (d: Date): string => d.toISOString().slice(0, 10);

/** Other bookings + maintenance blocks holding `roomIds` during [from, to). */
export async function findExtensionBlockers(
  client: BlockerFinder,
  input: { roomIds: string[]; reservationId: string; from: Date; to: Date },
): Promise<ExtensionBlocker[]> {
  const overlap = overlapWhere(input.from, input.to);
  const [allocs, blocks] = await Promise.all([
    client.roomAllocation.findMany({
      where: { roomId: { in: input.roomIds }, reservationId: { not: input.reservationId }, ...overlap },
      select: {
        startDate: true, endDate: true,
        room: { select: { number: true } },
        reservation: { select: { id: true, code: true, guest: { select: { fullName: true } } } },
      },
      orderBy: { startDate: "asc" },
    }),
    client.roomBlock.findMany({
      where: { roomId: { in: input.roomIds }, ...overlap },
      select: { startDate: true, endDate: true, reason: true, room: { select: { number: true } } },
      orderBy: { startDate: "asc" },
    }),
  ]);
  return [
    ...allocs.map((a): ExtensionBlocker => ({
      kind: "booking", roomNumber: a.room.number, reservationId: a.reservation.id, code: a.reservation.code,
      guestName: a.reservation.guest?.fullName ?? "—", from: ymd(a.startDate), to: ymd(a.endDate),
    })),
    ...blocks.map((b): ExtensionBlocker => ({
      kind: "block", roomNumber: b.room.number, reason: b.reason, from: ymd(b.startDate), to: ymd(b.endDate),
    })),
  ];
}

const short = (s: string): string =>
  new Date(`${s}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });

/** One readable sentence naming who holds the room — used in the error message. */
export function describeBlockers(roomLabel: string, blockers: ExtensionBlocker[]): string {
  if (blockers.length === 0) return `Room ${roomLabel} isn't free for the added nights.`;
  const parts = blockers.slice(0, 3).map((b) =>
    b.kind === "booking"
      ? `${b.code} (${b.guestName}, ${short(b.from)}–${short(b.to)})`
      : `maintenance block (${b.reason}, ${short(b.from)}–${short(b.to)})`,
  );
  const more = blockers.length > 3 ? ` and ${blockers.length - 3} more` : "";
  return `Room ${roomLabel} is booked for the added nights by ${parts.join(", ")}${more}. Extend into another free room, or move that booking first.`;
}
