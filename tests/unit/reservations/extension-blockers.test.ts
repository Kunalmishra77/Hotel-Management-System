/**
 * Extend stay when the room is booked after check-out (spec 03 FR-EX-2, T-59 —
 * client 20 Dec 2026): the refusal must NAME who holds the room, so reception
 * can move that booking or extend into another room instead of a dead end.
 */
import { describe, expect, it } from "vitest";
import { describeBlockers, findExtensionBlockers, type BlockerFinder } from "@/features/reservations/extension-blockers";

const d = (s: string) => new Date(`${s}T00:00:00.000Z`);

describe("findExtensionBlockers", () => {
  it("lists other bookings and maintenance blocks overlapping the added nights, excluding this booking", async () => {
    const seen: Record<string, unknown>[] = [];
    const client: BlockerFinder = {
      roomAllocation: {
        findMany: async (args) => {
          seen.push(args);
          return [{ startDate: d("2026-12-18"), endDate: d("2026-12-20"), room: { number: "2F-2" }, reservation: { id: "r2", code: "BK-1TSYQ1S7", guest: { fullName: "Asha Rao" } } }];
        },
      },
      roomBlock: {
        findMany: async () => [{ startDate: d("2026-12-19"), endDate: d("2026-12-21"), reason: "AC repair", room: { number: "2F-2" } }],
      },
    };
    const out = await findExtensionBlockers(client, { roomIds: ["room_2f2"], reservationId: "r1", from: d("2026-12-17"), to: d("2026-12-19") });
    expect(out).toEqual([
      { kind: "booking", roomNumber: "2F-2", reservationId: "r2", code: "BK-1TSYQ1S7", guestName: "Asha Rao", from: "2026-12-18", to: "2026-12-20" },
      { kind: "block", roomNumber: "2F-2", reason: "AC repair", from: "2026-12-19", to: "2026-12-21" },
    ]);
    const where = (seen[0] as { where: Record<string, unknown> }).where;
    expect(where.reservationId).toEqual({ not: "r1" });
    expect(where.startDate).toEqual({ lt: d("2026-12-19") });
    expect(where.endDate).toEqual({ gt: d("2026-12-17") });
  });
});

describe("describeBlockers", () => {
  it("names the booking code, guest and dates, and says what to do", () => {
    const msg = describeBlockers("2F-2", [
      { kind: "booking", roomNumber: "2F-2", reservationId: "r2", code: "BK-1TSYQ1S7", guestName: "Asha Rao", from: "2026-12-18", to: "2026-12-20" },
    ]);
    expect(msg).toContain("Room 2F-2");
    expect(msg).toContain("BK-1TSYQ1S7");
    expect(msg).toContain("Asha Rao");
    expect(msg).toContain("18 Dec");
    expect(msg).toMatch(/another free room/);
  });
  it("falls back to the plain message when nothing is found", () => {
    expect(describeBlockers("2F-2", [])).toBe("Room 2F-2 isn't free for the added nights.");
  });
  it("caps a long list", () => {
    const many = Array.from({ length: 5 }, (_, i) => ({ kind: "booking" as const, roomNumber: "2F-2", reservationId: `r${i}`, code: `BK-${i}`, guestName: "G", from: "2026-12-18", to: "2026-12-19" }));
    expect(describeBlockers("2F-2", many)).toContain("and 2 more");
  });
});
