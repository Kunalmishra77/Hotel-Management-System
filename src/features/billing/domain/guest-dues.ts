/**
 * A guest's dues across all their stays, and how one payment fills them —
 * 06 FR-GD-1/2 (client, 31 Dec 2026: "open the guest → total due, paid, which
 * stays are due, one line each; take payment and it fills them until ₹0"). PURE.
 *
 * Dues follow the journey rule (domain/journey.ts): a stay split across linked
 * bookings is netted first, so a leg in credit offsets its sibling; unrelated
 * stays are kept apart, so one stay's credit never hides another's due.
 * A payment fills the OLDEST due first, never more than a stay owes; more than
 * the total due is refused (the guest has nothing more to pay).
 */
import { journeyBalances, type JourneyFolio } from "./journey";

export type DueStay = JourneyFolio & { folioId: string; checkInDate: Date };
export type DueRow = { reservationId: string; folioId: string; duePaise: number };
export type Allocation = { reservationId: string; folioId: string; amountPaise: number };

/** Stays that still owe, oldest first, each with what it owes (journey-netted). */
export function dueRows(stays: readonly DueStay[]): DueRow[] {
  const nets = journeyBalances(stays);
  const parentOf = new Map(stays.map((s) => [s.reservationId, s.transferredFromId]));
  const rootOf = (id: string): string => {
    const seen = new Set<string>();
    let cur = id;
    for (;;) {
      if (seen.has(cur)) return cur;
      seen.add(cur);
      const p = parentOf.get(cur);
      if (!p || !parentOf.has(p)) return cur;
      cur = p;
    }
  };
  const left = new Map([...nets].map(([k, v]) => [k, v > 0n ? Number(v) : 0]));
  const rows: DueRow[] = [];
  for (const s of [...stays].sort((a, b) => a.checkInDate.getTime() - b.checkInDate.getTime())) {
    const bal = Number(s.balancePaise);
    if (bal <= 0) continue;
    const root = rootOf(s.reservationId);
    const due = Math.min(bal, left.get(root) ?? 0);
    if (due <= 0) continue;
    left.set(root, (left.get(root) ?? 0) - due);
    rows.push({ reservationId: s.reservationId, folioId: s.folioId, duePaise: due });
  }
  return rows;
}

/** Spread `amountPaise` over the due rows, oldest first. */
export function allocateGuestPayment(rows: readonly DueRow[], amountPaise: number): Allocation[] | { error: string } {
  const total = rows.reduce((s, r) => s + r.duePaise, 0);
  if (!Number.isInteger(amountPaise) || amountPaise <= 0) return { error: "Enter the amount received." };
  if (total === 0) return { error: "This guest has nothing due." };
  if (amountPaise > total) return { error: `That is more than the guest owes (₹${(total / 100).toFixed(2)}).` };
  let left = amountPaise;
  const out: Allocation[] = [];
  for (const r of rows) {
    if (left <= 0) break;
    const take = Math.min(left, r.duePaise);
    out.push({ reservationId: r.reservationId, folioId: r.folioId, amountPaise: take });
    left -= take;
  }
  return out;
}
