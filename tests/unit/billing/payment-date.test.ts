import { describe, it, expect } from "vitest";
import { resolveReceivedAt, MAX_BACKDATE_DAYS } from "@/features/billing/domain/payment-date";

// 23 Dec 2026, 09:00 IST
const NOW = new Date("2026-12-23T03:30:00.000Z");

describe("resolveReceivedAt (FR-8a back-dated payment)", () => {
  it("no date or today → now", () => {
    expect(resolveReceivedAt(undefined, NOW)).toEqual({ ok: true, receivedAt: null });
    expect(resolveReceivedAt("2026-12-23", NOW)).toEqual({ ok: true, receivedAt: null });
  });

  it("today is the IST day even just after midnight IST", () => {
    const justAfterMidnight = new Date("2026-12-22T18:40:00.000Z"); // 00:10 IST 23 Dec
    expect(resolveReceivedAt("2026-12-23", justAfterMidnight)).toEqual({ ok: true, receivedAt: null });
  });

  it("yesterday → noon IST of yesterday", () => {
    const r = resolveReceivedAt("2026-12-22", NOW);
    expect(r).toEqual({ ok: true, receivedAt: new Date("2026-12-22T06:30:00.000Z") });
  });

  it("rejects a future date", () => {
    const r = resolveReceivedAt("2026-12-24", NOW);
    expect(r.ok).toBe(false);
  });

  it(`rejects more than ${MAX_BACKDATE_DAYS} days back, allows exactly ${MAX_BACKDATE_DAYS}`, () => {
    expect(resolveReceivedAt("2026-10-24", NOW).ok).toBe(true); // 60 days
    expect(resolveReceivedAt("2026-10-23", NOW).ok).toBe(false); // 61 days
  });

  it("rejects garbage", () => {
    expect(resolveReceivedAt("2026-13-45", NOW).ok).toBe(false);
  });
});
