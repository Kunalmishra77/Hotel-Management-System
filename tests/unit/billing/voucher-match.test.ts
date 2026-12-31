/** 06 FR-VM-1 — match an OTA stay's bill to the uploaded voucher (client, 31 Dec 2026). */
import { describe, expect, it } from "vitest";
import { nightlyUnits, paymentTopUpPaise, planVoucherMatch } from "@/features/billing/domain/voucher-match";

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
