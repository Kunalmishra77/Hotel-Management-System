import { describe, expect, it } from "vitest";
import { preTaxRatePaise, rateEntryFor } from "@/features/reservations/domain/pricing";

describe("rateEntryFor — a returning guest's last rate re-bills the same amount (FR-RR-1)", () => {
  it("a rate typed as ₹2,500 incl. GST comes back as ₹2,500 incl. GST", () => {
    const pre = preTaxRatePaise(250_000, "inclusive");
    expect(rateEntryFor(pre)).toEqual({ gstInclusive: true, enteredPaise: 250_000 });
  });
  it("a whole-rupee pre-tax rate (₹2,100 + GST = ₹2,205) shows all-in when that is whole rupees", () => {
    expect(rateEntryFor(210_000)).toEqual({ gstInclusive: true, enteredPaise: 220_500 });
  });
  it("otherwise the exact pre-tax rate with GST on top", () => {
    const e = rateEntryFor(245_621);
    expect(e).toEqual({ gstInclusive: false, enteredPaise: 245_621 });
    expect(preTaxRatePaise(e.enteredPaise, "exclusive")).toBe(245_621);
  });
});
