/** 06 FR-VM-1 — match an OTA stay's bill to the uploaded voucher (client, 31 Dec 2026). */
import { describe, expect, it } from "vitest";
import { nightlyUnits, paiseAdjustmentsToReverse, paymentTopUpPaise, planVoucherMatch, voucherLines, voucherNightlyUnits } from "@/features/billing/domain/voucher-match";
import { grossWithGstPaise } from "@/lib/tax";

const d = (s: string) => new Date(`${s}T00:00:00Z`);
const bps = () => 500;

describe("nightlyUnits", () => {
  it("spreads the voucher's room charges evenly, remainder on the first nights", () => {
    expect(nightlyUnits(795_777, 3)).toEqual([265_259, 265_259, 265_259]);
    expect(nightlyUnits(100_001, 3)).toEqual([33_334, 33_334, 33_333]);
    expect(nightlyUnits(5, 0)).toEqual([]);
  });
});

describe("planVoucherMatch", () => {
  it("case 1 (old split rounding): same room rate, re-posts every night so GST is ₹132.63, bill = ₹8,355.66", () => {
    // Folio: 3 × ₹2,652.59 with CGST 66.31 + SGST 66.31 = ₹8,355.63.
    const nights = ["2026-12-28", "2026-12-29", "2026-12-30"].map((n, i) => ({ id: `n${i}`, businessDate: d(n), quantity: 1, unitPaise: 265_259, amountPaise: 265_259, gstPaise: 13_262 }));
    const plan = planVoucherMatch({ nights, roundOffs: [], voucher: { roomChargesPaise: 795_777, taxPaise: 39_789, grossPaise: 835_566 }, gstBpsFor: bps });
    expect(plan).toMatchObject({ exact: true, projectedGrossPaise: 835_566, deltaPaise: 3, reverseRoundOff: [] });
    expect("reprice" in plan && plan.reprice).toHaveLength(3);
    // Paid ₹8,355.63 → ₹0.03 still due → recorded as received from MMT.
    expect(paymentTopUpPaise(3)).toBe(3);
  });

  it("case 2 (typed ₹2,384.65 + a −₹0.02 round off): re-prices to ₹2,384.66 and drops the round off, bill = ₹7,511.67", () => {
    const nights = ["2026-12-28", "2026-12-29", "2026-12-30"].map((n, i) => ({ id: `n${i}`, businessDate: d(n), quantity: 1, unitPaise: 238_465, amountPaise: 238_465, gstPaise: 11_924 }));
    const plan = planVoucherMatch({ nights, roundOffs: [{ id: "ro", grossPaise: -2 }], voucher: { roomChargesPaise: 715_398, taxPaise: 35_769, grossPaise: 751_167 }, gstBpsFor: bps });
    expect(plan).toMatchObject({ exact: true, projectedGrossPaise: 751_167, reverseRoundOff: ["ro"] });
    // before: 3 × 2,503.89 − 0.02 = 7,511.65 → after 7,511.67.
    expect("deltaPaise" in plan && plan.deltaPaise).toBe(2);
  });

  it("does nothing when the bill already matches", () => {
    const nights = [{ id: "a", businessDate: d("2026-12-28"), quantity: 1, unitPaise: 265_259, amountPaise: 265_259, gstPaise: 13_263 }];
    const plan = planVoucherMatch({ nights, roundOffs: [], voucher: { roomChargesPaise: 265_259, taxPaise: 13_263, grossPaise: 278_522 }, gstBpsFor: bps });
    expect(plan).toMatchObject({ reprice: [], exact: true, deltaPaise: 0 });
  });

  it("flags a voucher whose GST does not add up instead of guessing", () => {
    const nights = [{ id: "a", businessDate: d("2026-12-28"), quantity: 1, unitPaise: 1, amountPaise: 1, gstPaise: 0 }];
    const plan = planVoucherMatch({ nights, roundOffs: [], voucher: { roomChargesPaise: 265_259, taxPaise: 31_831, grossPaise: 297_090 }, gstBpsFor: bps });
    expect(plan).toMatchObject({ exact: false });
  });

  it("refuses a stay with no nights or with aggregate lines", () => {
    expect(planVoucherMatch({ nights: [], roundOffs: [], voucher: { roomChargesPaise: 1, taxPaise: 0, grossPaise: 1 }, gstBpsFor: bps })).toHaveProperty("error");
    const agg = [{ id: "a", businessDate: d("2026-12-28"), quantity: 3, unitPaise: 1, amountPaise: 3, gstPaise: 0 }];
    expect(planVoucherMatch({ nights: agg, roundOffs: [], voucher: { roomChargesPaise: 3, taxPaise: 0, grossPaise: 3 }, gstBpsFor: bps })).toHaveProperty("error");
  });

  it("leaves a large 'round off' alone (it is not a paise fix)", () => {
    const nights = [{ id: "a", businessDate: d("2026-12-28"), quantity: 1, unitPaise: 265_259, amountPaise: 265_259, gstPaise: 13_263 }];
    const plan = planVoucherMatch({ nights, roundOffs: [{ id: "big", grossPaise: -5_000 }], voucher: { roomChargesPaise: 265_259, taxPaise: 13_263, grossPaise: 278_522 }, gstBpsFor: bps });
    expect(plan).toMatchObject({ reverseRoundOff: [] });
  });
});

describe("paymentTopUpPaise", () => {
  it("only fills a few paise (≤ ₹1), never a real balance or a credit", () => {
    expect(paymentTopUpPaise(100)).toBe(100);
    expect(paymentTopUpPaise(101)).toBeNull();
    expect(paymentTopUpPaise(0)).toBeNull();
    expect(paymentTopUpPaise(-3)).toBeNull();
  });
});

describe("voucherLines — which lines a voucher speaks for", () => {
  const line = (id: string, type: string, date: string, amount: number, description = "", reversalOfId: string | null = null) => ({
    id, type, description, businessDate: d(date), reversalOfId, amountPaise: amount, cgstPaise: 0, sgstPaise: 0, igstPaise: 0,
  });
  const mmt = { bookingSource: "MAKEMYTRIP", extensions: [] };

  it("an MMT stay with no extras: its nights AND the round-off on the MMT bill (the 1249 case)", () => {
    const lines = [line("n1", "ROOM", "2026-12-28", 238_465), line("n2", "ROOM", "2026-12-29", 238_465), line("r", "MISC", "2026-12-31", -2, "Round off")];
    const v = voucherLines(lines, mmt, "MAKEMYTRIP");
    expect(v.nights.map((l) => l.id)).toEqual(["n1", "n2"]);
    expect(v.roundOffs.map((l) => l.id)).toEqual(["r"]);
  });

  it("extras on the stay: the round-off rides the Direct bill, so the voucher leaves it alone", () => {
    const lines = [line("n1", "ROOM", "2026-12-28", 238_465), line("f", "FOOD", "2026-12-28", 50_000), line("r", "MISC", "2026-12-31", -2, "Round off")];
    expect(voucherLines(lines, mmt, "MAKEMYTRIP").roundOffs).toEqual([]);
  });

  it("a direct extension's nights are never re-priced to the OTA voucher; reversed nights drop out", () => {
    const ctx = { bookingSource: "AGODA", extensions: [{ fromDate: d("2026-12-30"), toDate: d("2027-01-01"), source: "DIRECT" }] };
    const lines = [line("n1", "ROOM", "2026-12-28", 300_000), line("n2", "ROOM", "2026-12-29", 300_000), line("x", "REVERSAL", "2026-12-31", -300_000, "Reversal", "n2"), line("n2b", "ROOM", "2026-12-29", 290_000), line("e1", "ROOM", "2026-12-30", 250_000)];
    expect(voucherLines(lines, ctx, "AGODA").nights.map((l) => l.id)).toEqual(["n1", "n2b"]);
  });

  it("Booking.com is its own bill now (client, 31 Dec 2026): its nights and the round-off on that bill", () => {
    const lines = [line("n1", "ROOM", "2026-12-28", 300_000), line("r", "MISC", "2026-12-31", -40, "Round off")];
    const v = voucherLines(lines, { bookingSource: "BOOKING_COM", extensions: [] }, "BOOKING_COM");
    expect(v.nights.map((l) => l.id)).toEqual(["n1"]);
    expect(v.roundOffs.map((l) => l.id)).toEqual(["r"]);
  });
});

describe("nights priced differently by the OTA (client, 2 Jan 2027 — T-VM-5)", () => {
  // MMT voucher: 3 × ₹2,425.16 + ₹2,552.80 = ₹9,828.28, GST per night 121.26×3 + 127.64 = ₹491.42, gross ₹10,319.70.
  const gstOf = (u: number) => grossWithGstPaise(u, 500) - u;
  const voucher = { roomChargesPaise: 982_828, taxPaise: 49_142, grossPaise: 1_031_970 };

  it("an even spread can't reach the voucher's GST — the nudged spread does, to the paisa", () => {
    expect(nightlyUnits(982_828, 4).reduce((s, u) => s + gstOf(u), 0)).toBe(49_140);
    const units = voucherNightlyUnits(982_828, 49_142, 4, gstOf);
    expect(units.reduce((s, u) => s + u, 0)).toBe(982_828);
    expect(units.reduce((s, u) => s + gstOf(u), 0)).toBe(49_142);
    // Only a few paise move between nights.
    for (const u of units) expect(Math.abs(u - 245_707)).toBeLessThan(50);
  });

  it("the stay billed 4 × ₹2,457.07 at the old CGST=SGST split (₹10,319.72) now matches the voucher (₹10,319.70)", () => {
    const nights = ["2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31"].map((n, i) => ({ id: `n${i}`, businessDate: d(n), quantity: 1, unitPaise: 245_707, amountPaise: 245_707, gstPaise: 12_286 }));
    const plan = planVoucherMatch({ nights, roundOffs: [], voucher, gstBpsFor: bps });
    expect(plan).toMatchObject({ exact: true, projectedGrossPaise: 1_031_970, deltaPaise: -2 });
  });

  it("the hand-typed ₹0.03 becomes an overpayment: reversed, then ₹0.01 topped up as the voucher difference", () => {
    // Paid 10,319.69 (OTA) + 0.03 (typed at check-out); bill after matching 10,319.70 → credit 0.02.
    const rev = paiseAdjustmentsToReverse(-2, [{ id: "p3", amountPaise: 3, reference: null }]);
    expect(rev).toEqual(["p3"]);
    expect(paymentTopUpPaise(-2 + 3)).toBe(1);
  });

  it("never reverses anything without a small credit, a big payment, or our own voucher difference", () => {
    expect(paiseAdjustmentsToReverse(0, [{ id: "a", amountPaise: 3, reference: null }])).toEqual([]);
    expect(paiseAdjustmentsToReverse(-500, [{ id: "a", amountPaise: 3, reference: null }])).toEqual([]);
    expect(paiseAdjustmentsToReverse(-2, [{ id: "a", amountPaise: 50_000, reference: null }, { id: "b", amountPaise: 1, reference: "NH1 voucher difference" }])).toEqual([]);
  });
});
