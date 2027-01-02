/**
 * The "Payments received" table printed on a bill (spec 06 FR-8b, client 29 Dec 2026):
 * every payment that paid THIS bill, with its date, mode and amount, instead of one
 * combined "UPI, Cash" line.
 *
 * Pure — no I/O. Input is the folio's payments in the same order that was passed to
 * `billParts`, plus (for a split stay) that bill's `allocations`.
 */

export type BillPaymentInput = {
  id: string;
  receivedAt: Date;
  mode: string;
  reference: string | null;
  amountPaise: number | bigint;
  isRefund: boolean;
};

export type BillPaymentRow = {
  receivedAt: Date;
  mode: string;
  /** What the guest may see: internal markers (ADVANCE:/CORRECTION:) are not printed. */
  reference: string | null;
  /** Signed: a refund is negative. */
  amountPaise: number;
  isRefund: boolean;
};

const CORRECTION = "CORRECTION:";
const correctedId = (ref: string): string => ref.slice(CORRECTION.length).split(" ")[0] ?? "";

/** A reference safe to print: the advance marker becomes words, any other internal marker is dropped. */
export function printableReference(ref: string | null): string | null {
  if (!ref) return null;
  if (ref.startsWith("ADVANCE:")) return "Advance at booking";
  if (/^[A-Z_]+:/.test(ref)) return null;
  return ref;
}

/**
 * Rows for one bill. `allocations` = null → the whole folio (every payment, full
 * amount). A corrected payment (mode fixed via "Correct" → a CORRECTION refund +
 * the right entry) cancels out with its correction refund, so only the right entry
 * is printed — the guest never sees "Cash ₹2,850, refund ₹2,850, UPI ₹2,850".
 */
export function billPaymentRows(
  payments: readonly BillPaymentInput[],
  allocations: readonly { index: number; amountPaise: number }[] | null,
): BillPaymentRow[] {
  const amountFor = new Map<number, number>();
  if (allocations) for (const a of allocations) amountFor.set(a.index, a.amountPaise);
  else payments.forEach((p, i) => amountFor.set(i, p.isRefund ? -Number(p.amountPaise) : Number(p.amountPaise)));

  // Corrected originals + their correction refunds cancel out — drop both.
  const corrected = new Set(
    // The marker is `CORRECTION:<paymentId> <reason>` — only the id up to the first space.
    payments.filter((p) => p.isRefund && p.reference?.startsWith(CORRECTION)).map((p) => correctedId(p.reference!)),
  );
  const rows: BillPaymentRow[] = [];
  payments.forEach((p, i) => {
    const amt = amountFor.get(i) ?? 0;
    if (amt === 0) return;
    if (corrected.has(p.id)) return;
    if (p.isRefund && p.reference?.startsWith(CORRECTION) && corrected.has(correctedId(p.reference))) return;
    rows.push({ receivedAt: p.receivedAt, mode: p.mode, reference: printableReference(p.reference), amountPaise: amt, isRefund: p.isRefund });
  });
  return rows.sort((a, b) => a.receivedAt.getTime() - b.receivedAt.getTime());
}
