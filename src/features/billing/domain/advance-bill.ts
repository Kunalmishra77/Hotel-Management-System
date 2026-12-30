/**
 * Advance bill → final bill at check-out — 06 FR-RV-7 (client 29 Dec 2026). PURE.
 *
 * A bill issued mid-stay (an "advance bill") is a snapshot. Food, laundry or an
 * extra night added afterwards make it wrong, so at check-out every live bill
 * whose total no longer matches the folio's current total for that bill gets the
 * next revision (same number). Matching: a bill of the same part, or — when the
 * stay is a single bill — an older whole-stay bill (part null). A stay that is
 * now split but still carries one whole-stay bill is left to staff ("Correct
 * bill" absorbs it), since deciding which part it becomes is a judgement call.
 */

export type LiveBill = { id: string; billPart: string | null; totalPaise: number };
export type CurrentBill = { part: string; totalPaise: number };
export type BillRevision = { invoiceId: string; part: string; fromPaise: number; toPaise: number };

export function billsToRevise(live: LiveBill[], current: CurrentBill[]): BillRevision[] {
  const out: BillRevision[] = [];
  for (const c of current) {
    if (c.totalPaise <= 0) continue; // never a ₹0 or negative bill
    const match = live.find((b) => b.billPart === c.part) ?? (current.length === 1 ? live.find((b) => b.billPart === null) : undefined);
    if (match && match.totalPaise !== c.totalPaise) {
      out.push({ invoiceId: match.id, part: c.part, fromPaise: match.totalPaise, toPaise: c.totalPaise });
    }
  }
  return out;
}

/** The audit reason of an automatic revision, in rupees. */
export function autoRevisionReason(r: BillRevision): string {
  const rs = (p: number) => `₹${(p / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return `Auto-revised at check-out: the advance bill was ${rs(r.fromPaise)}, the stay's final total is ${rs(r.toPaise)}`;
}
