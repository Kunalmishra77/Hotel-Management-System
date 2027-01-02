import { describe, expect, it } from "vitest";
import { billPaymentRows, printableReference, type BillPaymentInput } from "@/features/billing/domain/bill-payments";
import { billParts, type PartContext, type PartLine } from "@/features/billing/domain/bill-parts";

const at = (s: string) => new Date(`${s}T06:30:00Z`);
const pay = (id: string, day: string, mode: string, amountPaise: number, reference: string | null = null, isRefund = false): BillPaymentInput => ({
  id, receivedAt: at(day), mode, reference, amountPaise, isRefund,
});
const total = (rows: ReturnType<typeof billPaymentRows>) => rows.reduce((s, r) => s + r.amountPaise, 0);

describe("bill payments table (FR-8b)", () => {
  it("lists every payment with its own date and mode, oldest first", () => {
    const rows = billPaymentRows([pay("p2", "2026-12-14", "CASH", 100_000), pay("p1", "2026-12-12", "UPI", 250_000)], null);
    expect(rows.map((r) => [r.receivedAt.toISOString().slice(0, 10), r.mode, r.amountPaise])).toEqual([
      ["2026-12-12", "UPI", 250_000],
      ["2026-12-14", "CASH", 100_000],
    ]);
  });

  it("a refund prints as a negative row", () => {
    const rows = billPaymentRows([pay("p1", "2026-12-12", "UPI", 300_000), pay("r1", "2026-12-13", "UPI", 50_000, "overpaid", true)], null);
    expect(rows.map((r) => r.amountPaise)).toEqual([300_000, -50_000]);
    expect(total(rows)).toBe(250_000);
  });

  it("a corrected payment shows only the right entry (Anthony: Cash ₹2,850 → UPI)", () => {
    const rows = billPaymentRows(
      [
        pay("cash", "2026-12-27", "CASH", 285_000),
        pay("fix", "2026-12-28", "CASH", 285_000, "CORRECTION:cash", true),
        pay("upi", "2026-12-28", "UPI", 285_000),
      ],
      null,
    );
    expect(rows.map((r) => [r.mode, r.amountPaise])).toEqual([["UPI", 285_000]]);
  });

  it("a correction that carries a reason (as the app writes it) still cancels its payment", () => {
    const rows = billPaymentRows(
      [
        pay("ota", "2026-12-28", "ONLINE", 1_031_969),
        pay("p3", "2027-01-01", "ONLINE", 3),
        pay("c3", "2027-01-01", "ONLINE", 3, "CORRECTION:p3 paise adjustment — bill matched to voucher NH1", true),
        pay("top", "2026-12-28", "ONLINE", 1, "NH1 voucher difference"),
      ],
      null,
    );
    expect(rows.map((r) => r.amountPaise)).toEqual([1_031_969, 1]);
    expect(total(rows)).toBe(1_031_970);
  });

  it("internal markers are never printed", () => {
    expect(printableReference("ADVANCE:res_123")).toBe("Advance at booking");
    expect(printableReference("CORRECTION:abc")).toBeNull();
    expect(printableReference("UTR 4471")).toBe("UTR 4471");
    expect(printableReference(null)).toBeNull();
  });

  it("on a split stay each bill lists only the money that paid it", () => {
    const d = (s: string) => new Date(`${s}T00:00:00Z`);
    const night = (id: string, date: string): PartLine => ({
      id, type: "ROOM", description: "x", businessDate: d(date), reversalOfId: null, amountPaise: 200_000, cgstPaise: 5_000, sgstPaise: 5_000, igstPaise: 0,
    });
    // MMT for 1 Dec (prepaid online), direct extension 2 Dec paid in cash at the desk.
    const ctx: PartContext = { bookingSource: "MAKEMYTRIP", extensions: [{ fromDate: d("2026-12-02"), toDate: d("2026-12-03"), source: "DIRECT" }] };
    const payments = [pay("adv", "2026-11-28", "ONLINE", 210_000, "ADVANCE:res1"), pay("c", "2026-12-02", "CASH", 210_000)];
    const parts = billParts([night("n1", "2026-12-01"), night("n2", "2026-12-02")], payments, ctx);
    const direct = parts.find((p) => p.part === "DIRECT")!;
    const ota = parts.find((p) => p.part === "MAKEMYTRIP")!;
    expect(billPaymentRows(payments, direct.allocations).map((r) => [r.mode, r.amountPaise])).toEqual([["CASH", 210_000]]);
    expect(billPaymentRows(payments, ota.allocations).map((r) => [r.mode, r.amountPaise, r.reference])).toEqual([["ONLINE", 210_000, "Advance at booking"]]);
  });

  it("one desk payment split across two bills prints its share on each", () => {
    const d = (s: string) => new Date(`${s}T00:00:00Z`);
    const night = (id: string, date: string): PartLine => ({
      id, type: "ROOM", description: "x", businessDate: d(date), reversalOfId: null, amountPaise: 200_000, cgstPaise: 5_000, sgstPaise: 5_000, igstPaise: 0,
    });
    const ctx: PartContext = { bookingSource: "AGODA", extensions: [{ fromDate: d("2026-12-02"), toDate: d("2026-12-03"), source: "DIRECT" }] };
    const payments = [pay("c", "2026-12-02", "CASH", 420_000)];
    const parts = billParts([night("n1", "2026-12-01"), night("n2", "2026-12-02")], payments, ctx);
    for (const p of parts) expect(total(billPaymentRows(payments, p.allocations))).toBe(p.paidPaise);
  });
});
