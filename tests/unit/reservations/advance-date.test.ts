import { describe, expect, it } from "vitest";
import { advanceReceivedAt } from "@/features/reservations/domain/advance-date";

describe("advanceReceivedAt (spec 03 FR-AD-1)", () => {
  const day = new Date("2026-12-05T00:00:00.000Z"); // 5 Dec, IST

  it("stamps a past advance at noon IST of that day", () => {
    const at = advanceReceivedAt(day, "Asia/Kolkata", new Date("2026-12-10T10:00:00.000Z"));
    expect(at.toISOString()).toBe("2026-12-05T06:30:00.000Z");
  });

  it("never stamps an advance paid today later than now", () => {
    const now = new Date("2026-12-05T03:00:00.000Z"); // 08:30 IST, before noon
    expect(advanceReceivedAt(day, "Asia/Kolkata", now)).toEqual(now);
  });
});
