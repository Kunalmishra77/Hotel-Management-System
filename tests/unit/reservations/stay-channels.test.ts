/**
 * Rate change on a mixed-channel stay (spec 03 FR-RT-1, T-61 — client 21 Dec 2026).
 * BK-PRACNUA7: 16 Dec on MakeMyTrip (prepaid ₹3,049.58), 17–18 Dec extended Direct.
 */
import { describe, expect, it } from "vitest";
import { stayChannels } from "@/features/reservations/domain/stay-channels";
import { billParts, type PartLine } from "@/features/billing/domain/bill-parts";

const d = (s: string) => new Date(`${s}T00:00:00.000Z`);
const ext = [{ fromDate: d("2026-12-17"), toDate: d("2026-12-19"), source: "DIRECT" }];

describe("stayChannels", () => {
  it("splits the nights by the channel that sold them", () => {
    expect(stayChannels("MAKEMYTRIP", ext, d("2026-12-16"), d("2026-12-19"))).toEqual([
      { source: "MAKEMYTRIP", nights: ["2026-12-16"] },
      { source: "DIRECT", nights: ["2026-12-17", "2026-12-18"] },
    ]);
  });
  it("one channel when there is no extension, or it came through the same channel", () => {
    expect(stayChannels("DIRECT", [], d("2026-12-16"), d("2026-12-18"))).toHaveLength(1);
    expect(stayChannels("DIRECT", ext, d("2026-12-16"), d("2026-12-19"))).toHaveLength(1);
  });
  it("a day-use stay is one night", () => {
    expect(stayChannels("DIRECT", [], d("2026-12-16"), d("2026-12-16"))).toEqual([{ source: "DIRECT", nights: ["2026-12-16"] }]);
  });
});

describe("the client's stay", () => {
  const room = (id: string, day: string, amountPaise: number, tax: number): PartLine =>
    ({ id, type: "ROOM", businessDate: d(day), reversalOfId: null, amountPaise, cgstPaise: tax, sgstPaise: tax, igstPaise: 0 });
  const payments = [
    { mode: "ONLINE", reference: "ADVANCE:x", amountPaise: 304_958, isRefund: false },
    { mode: "UPI", reference: null, amountPaise: 525_000, isRefund: false },
  ];
  it("re-pricing only the Direct nights settles both bills at ₹0", () => {
    const lines = [room("a", "2026-12-16", 290_436, 7_261), room("b", "2026-12-17", 250_000, 6_250), room("c", "2026-12-18", 250_000, 6_250)];
    const parts = billParts(lines, payments, { bookingSource: "MAKEMYTRIP", extensions: ext });
    expect(parts.map((p) => [p.part, p.chargesPaise, p.balancePaise])).toEqual([["MAKEMYTRIP", 304_958, 0], ["DIRECT", 525_000, 0]]);
  });
});
