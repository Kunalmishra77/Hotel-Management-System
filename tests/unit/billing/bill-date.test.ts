import { describe, expect, it } from "vitest";
import { resolveBillDate } from "@/features/billing/domain/bill-date";

const now = new Date("2026-12-29T10:00:00Z"); // 29 Dec, 15:30 IST

describe("corrected bill date (FR-RV-4)", () => {
  it("empty keeps the current date", () => expect(resolveBillDate(undefined, now)).toEqual({ ok: true, issuedAt: null }));
  it("a past day is stored at 12:00 IST that day", () => {
    const r = resolveBillDate("2026-12-14", now);
    expect(r.ok && r.issuedAt?.toISOString()).toBe("2026-12-14T06:30:00.000Z");
  });
  it("today is allowed", () => expect(resolveBillDate("2026-12-29", now).ok).toBe(true));
  it("a future day is refused", () => expect(resolveBillDate("2026-12-30", now)).toEqual({ ok: false, message: "The bill date can't be in the future." }));
  it("garbage is refused", () => expect(resolveBillDate("2026-13-45", now).ok).toBe(false));
});
