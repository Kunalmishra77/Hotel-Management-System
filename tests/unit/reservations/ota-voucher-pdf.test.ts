/**
 * OTA voucher read from the uploaded PDF (client, 29 Dec 2026 — 03 FR-OV-4/5).
 * Fixtures: the text unpdf extracts from two real Go-MMT host vouchers, guest
 * names and PNRs replaced. NH90000000000001 was booked via MyBiz (corporate) and
 * carries "Customer GST Details"; NH70000000000002 is a plain MakeMyTrip booking.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseOtaVoucher } from "@/features/reservations/domain/ota-voucher";

const fixture = (f: string) => readFileSync(join(__dirname, "fixtures", f), "utf8");
const MYBIZ = fixture("mmt-mybiz-voucher.txt");
const PLAIN = fixture("mmt-voucher.txt");

describe("Go-MMT voucher PDF — deductions and company GST", () => {
  it("MyBiz: reads the booking, what MMT keeps and what it pays the property", () => {
    const r = parseOtaVoucher(MYBIZ);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const v = r.voucher;
    expect(v.channelRef).toBe("NH90000000000001");
    expect(v.bookedVia).toBe("MyBiz");
    expect(v.grossPaise).toBe(584268);
    expect(v.deductions).toEqual({
      commissionPaise: 100160,
      gstOnCommissionPaise: 18029,
      tcsPaise: 2782,
      tdsPaise: 556,
    });
    expect(v.payablePaise).toBe(462741);
    // The four deductions reconcile exactly: gross − commission − GST − TCS − TDS = payable.
    const d = v.deductions!;
    expect(v.grossPaise - d.commissionPaise - d.gstOnCommissionPaise - d.tcsPaise - d.tdsPaise).toBe(v.payablePaise);
  });

  it("MyBiz: the company the GST bill goes to", () => {
    const r = parseOtaVoucher(MYBIZ);
    expect(r.ok && r.voucher.customer).toEqual({
      name: "MAKEMYTRIP",
      address: "9TH FLOOR, 909, NAURANG HOUSE 21, KG MARG, CONNAUGHT PLACE, NEW DELHI, NEW DELHI 110001",
      gstin: "07AADCM5146R3ZV",
    });
  });

  it("plain MakeMyTrip: deductions read, no company block", () => {
    const r = parseOtaVoucher(PLAIN);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.voucher.bookedVia).toBe("MakeMyTrip");
    expect(r.voucher.customer).toBeNull();
    expect(r.voucher.deductions).toEqual({ commissionPaise: 66489, gstOnCommissionPaise: 11968, tcsPaise: 2216, tdsPaise: 443 });
    expect(r.voucher.payablePaise).toBe(384311);
    expect(r.voucher.grossPaise).toBe(465427);
  });

  it("a voucher without the deduction lines still reads (deductions null)", () => {
    const cut = PLAIN.replace(/5\. Go-MMT Commission[\s\S]*$/, "Payable to Property (A-B-C) ₹ 3,843.11");
    const r = parseOtaVoucher(cut);
    expect(r.ok && r.voucher.deductions).toBeNull();
  });
});
