import { describe, expect, it } from "vitest";
import { autoRevisionReason, billsToRevise } from "@/features/billing/domain/advance-bill";

describe("billsToRevise (06 FR-RV-7)", () => {
  it("revises an advance bill when food was added after it", () => {
    expect(billsToRevise([{ id: "inv1", billPart: "DIRECT", totalPaise: 500000 }], [{ part: "DIRECT", totalPaise: 562000 }])).toEqual([
      { invoiceId: "inv1", part: "DIRECT", fromPaise: 500000, toPaise: 562000 },
    ]);
  });

  it("leaves a bill that still matches the folio", () => {
    expect(billsToRevise([{ id: "inv1", billPart: "DIRECT", totalPaise: 500000 }], [{ part: "DIRECT", totalPaise: 500000 }])).toEqual([]);
  });

  it("matches an older whole-stay bill only on a single-bill stay", () => {
    const old = [{ id: "inv0", billPart: null, totalPaise: 100000 }];
    expect(billsToRevise(old, [{ part: "DIRECT", totalPaise: 120000 }])).toHaveLength(1);
    expect(billsToRevise(old, [{ part: "DIRECT", totalPaise: 120000 }, { part: "MAKEMYTRIP", totalPaise: 300000 }])).toEqual([]);
  });

  it("handles each bill of a split stay on its own and skips ₹0 bills", () => {
    const live = [
      { id: "d", billPart: "DIRECT", totalPaise: 10000 },
      { id: "o", billPart: "MAKEMYTRIP", totalPaise: 300000 },
    ];
    const res = billsToRevise(live, [{ part: "DIRECT", totalPaise: 25000 }, { part: "MAKEMYTRIP", totalPaise: 300000 }, { part: "AGODA", totalPaise: 0 }]);
    expect(res.map((r) => r.invoiceId)).toEqual(["d"]);
  });

  it("never revises to a ₹0 or negative bill", () => {
    expect(billsToRevise([{ id: "inv1", billPart: "DIRECT", totalPaise: 500000 }], [{ part: "DIRECT", totalPaise: 0 }])).toEqual([]);
  });

  it("writes a readable reason", () => {
    expect(autoRevisionReason({ invoiceId: "x", part: "DIRECT", fromPaise: 500000, toPaise: 562050 })).toBe(
      "Auto-revised at check-out: the advance bill was ₹5,000.00, the stay's final total is ₹5,620.50",
    );
  });
});
