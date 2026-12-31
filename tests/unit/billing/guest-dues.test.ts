/** 06 FR-GD-1/2 — a guest's dues across stays, and one payment filling them oldest first. */
import { describe, expect, it } from "vitest";
import { allocateGuestPayment, dueRows, type DueStay } from "@/features/billing/domain/guest-dues";

const d = (s: string) => new Date(`${s}T00:00:00Z`);
const stay = (id: string, checkIn: string, bal: number, from: string | null = null): DueStay => ({
  reservationId: id, folioId: `f-${id}`, transferredFromId: from, checkInDate: d(checkIn), balancePaise: BigInt(bal),
});

describe("dueRows", () => {
  it("lists only stays that owe, oldest first", () => {
    const rows = dueRows([stay("c", "2026-12-26", 500_000), stay("a", "2026-12-05", 0), stay("b", "2026-12-19", 231_000)]);
    expect(rows).toEqual([
      { reservationId: "b", folioId: "f-b", duePaise: 231_000 },
      { reservationId: "c", folioId: "f-c", duePaise: 500_000 },
    ]);
  });

  it("a linked leg in credit offsets its sibling; an unrelated stay's credit does not", () => {
    // Journey x→y: x paid ₹1,000 too much, y owes ₹3,000 → ₹2,000 due. z in credit stays apart.
    const rows = dueRows([stay("x", "2026-12-01", -100_000), stay("y", "2026-12-03", 300_000, "x"), stay("z", "2026-12-10", -50_000), stay("w", "2026-12-12", 10_000)]);
    expect(rows.map((r) => [r.reservationId, r.duePaise])).toEqual([["y", 200_000], ["w", 10_000]]);
  });
});

describe("allocateGuestPayment", () => {
  const rows = [
    { reservationId: "b", folioId: "f-b", duePaise: 231_000 },
    { reservationId: "c", folioId: "f-c", duePaise: 500_000 },
  ];
  it("fills the oldest stay first, then the next", () => {
    expect(allocateGuestPayment(rows, 300_000)).toEqual([
      { reservationId: "b", folioId: "f-b", amountPaise: 231_000 },
      { reservationId: "c", folioId: "f-c", amountPaise: 69_000 },
    ]);
  });
  it("the full amount clears every stay", () => {
    const a = allocateGuestPayment(rows, 731_000);
    expect(Array.isArray(a) && a.reduce((s, x) => s + x.amountPaise, 0)).toBe(731_000);
  });
  it("refuses more than is due, zero, and a guest with nothing due", () => {
    expect(allocateGuestPayment(rows, 731_001)).toMatchObject({ error: expect.stringContaining("₹7310.00") });
    expect(allocateGuestPayment(rows, 0)).toHaveProperty("error");
    expect(allocateGuestPayment([], 100)).toEqual({ error: "This guest has nothing due." });
  });
});
