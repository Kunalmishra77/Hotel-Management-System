/**
 * Match a stay's OTA nights to the uploaded OTA voucher — 06 FR-VM-1 (client,
 * 31 Dec 2026: "MMT voucher uploaded but the bill is ₹8,355.63, the voucher says
 * ₹8,355.66"). PURE.
 *
 * The voucher is the truth for an OTA stay: MakeMyTrip tells the property to bill
 * the guest the voucher's "Property Gross Charges". So the plan:
 *  1. each OTA night is re-priced to the voucher's room charge for that night
 *     (the voucher total spread evenly; any paisa left over goes to the first
 *     nights), re-posted only where the price or its GST actually changes;
 *  2. a small "Round off" line on those nights (≤ ₹1, added at check-out to force
 *     the bill to the typed payment) is reversed — the voucher figure needs none;
 *  3. if the prepaid OTA payment was typed a few paise short (≤ ₹1), the
 *     difference is recorded as received from the OTA, so the stay closes at ₹0.
 *
 * Nights priced differently by the OTA (client, 2 Jan 2027 — an MMT stay,
 * 3 × ₹2,425.16 + 1 × ₹2,552.80, GST ₹491.42): an even spread
 * (4 × ₹2,457.07) gives GST ₹491.40 because GST is rounded per night, so the
 * match refused. The spread is now nudged a few paise between nights until the
 * GST total equals the voucher's "Property Taxes" too (`voucherNightlyUnits`) —
 * room total, GST and gross then all equal the voucher to the paisa.
 */
import { grossWithGstPaise } from "@/lib/tax";
import { activeLines, type LedgerLine } from "./reversal";
import { assignParts, DIRECT_PART, lineSource, partOfSource, type PartContext, type PartLine } from "./bill-parts";

export type MatchNight = { id: string; businessDate: Date; quantity: number; unitPaise: number; amountPaise: number; gstPaise: number };
export type MatchRoundOff = { id: string; grossPaise: number };
export type VoucherFigures = { roomChargesPaise: number; taxPaise: number; grossPaise: number };

export type VoucherMatchPlan = {
  /** Nights to reverse + re-post at `unitPaise`. */
  reprice: { id: string; unitPaise: number }[];
  /** Round-off lines to reverse. */
  reverseRoundOff: string[];
  /** The OTA nights' gross after the plan (room + GST). */
  projectedGrossPaise: number;
  /** True when that equals the voucher's gross to the paisa. */
  exact: boolean;
  /** Change in the folio's total (after − before), paise. */
  deltaPaise: number;
};

/** Largest gap a typed OTA payment / round-off may have from the voucher and still be auto-fixed. */
export const MAX_PAISE_GAP = 100;

/** Spread the voucher's room charges over the nights: equal, remainder on the first nights. */
export function nightlyUnits(roomChargesPaise: number, nights: number): number[] {
  if (nights <= 0) return [];
  const base = Math.floor(roomChargesPaise / nights);
  const rem = roomChargesPaise - base * nights;
  return Array.from({ length: nights }, (_, i) => base + (i < rem ? 1 : 0));
}

/**
 * Nightly room charges that add up to the voucher's room charges AND whose
 * per-night GST adds up to the voucher's taxes. Starts from the even spread and
 * moves the fewest paise between nights, one GST paisa at a time. Returns the
 * even spread unchanged when it already matches, or when no nudge can reach the
 * voucher's taxes (the caller then reports the mismatch).
 */
export function voucherNightlyUnits(roomChargesPaise: number, taxPaise: number, nights: number, gstFor: (unitPaise: number) => number): number[] {
  const units = nightlyUnits(roomChargesPaise, nights);
  const tax = () => units.reduce((s, u) => s + gstFor(u), 0);
  // Each step changes the GST total by exactly one paisa; at most ~n/2 steps are possible.
  for (let step = 0; step < nights * 2 && tax() !== taxPaise; step++) {
    const want = taxPaise > tax() ? 1 : -1;
    let moved = false;
    for (let d = 1; d <= 400 && !moved; d++) {
      for (let i = 0; i < units.length && !moved; i++) {
        for (let j = 0; j < units.length && !moved; j++) {
          const a = units[i] ?? 0;
          const b = units[j] ?? 0;
          if (i === j || b - d <= 0) continue;
          if (gstFor(a + d) + gstFor(b - d) - gstFor(a) - gstFor(b) === want) {
            units[i] = a + d;
            units[j] = b - d;
            moved = true;
          }
        }
      }
    }
    if (!moved) break;
  }
  return units;
}

export function planVoucherMatch(input: {
  nights: MatchNight[];
  roundOffs: MatchRoundOff[];
  voucher: VoucherFigures;
  /** GST rate (bps) for a room-night at `unitPaise` (tariff band). */
  gstBpsFor: (unitPaise: number) => number;
}): VoucherMatchPlan | { error: string } {
  const nights = [...input.nights].sort((a, b) => a.businessDate.getTime() - b.businessDate.getTime());
  if (nights.length === 0) return { error: "This stay has no room-nights for this OTA yet." };
  if (nights.some((n) => n.quantity !== 1)) return { error: "This stay's room charges are not posted night by night — use Fix room rate." };
  const gstOf = (unit: number) => grossWithGstPaise(unit, input.gstBpsFor(unit)) - unit;
  const units = voucherNightlyUnits(input.voucher.roomChargesPaise, input.voucher.taxPaise, nights.length, gstOf);
  let projected = 0;
  let before = 0;
  const reprice: { id: string; unitPaise: number }[] = [];
  nights.forEach((n, i) => {
    const unit = units[i] ?? 0;
    const gross = grossWithGstPaise(unit, input.gstBpsFor(unit));
    projected += gross;
    before += n.amountPaise + n.gstPaise;
    if (n.unitPaise !== unit || n.amountPaise + n.gstPaise !== gross) reprice.push({ id: n.id, unitPaise: unit });
  });
  const small = input.roundOffs.filter((r) => Math.abs(r.grossPaise) <= MAX_PAISE_GAP);
  const roundOffGross = small.reduce((s, r) => s + r.grossPaise, 0);
  return {
    reprice,
    reverseRoundOff: small.map((r) => r.id),
    projectedGrossPaise: projected,
    exact: projected === input.voucher.grossPaise,
    deltaPaise: projected - before - roundOffGross,
  };
}

/**
 * The few paise still owed after matching, when the prepaid OTA payment was typed
 * short — recorded as received from the OTA. Null when nothing (or too much) is due.
 */
export function paymentTopUpPaise(balanceAfterPaise: number): number | null {
  return balanceAfterPaise > 0 && balanceAfterPaise <= MAX_PAISE_GAP ? balanceAfterPaise : null;
}

export type PaiseAdjustment = { id: string; amountPaise: number; reference: string | null };

/**
 * Paise payments typed by hand to close the old mismatch (a 2 Jan 2027 MMT stay: "Online
 * ₹0.03" at check-out) become an OVERPAYMENT once the bill matches the voucher.
 * When matching leaves a small credit (≤ ₹1), those tiny payments (≤ ₹1 each,
 * never the stay's first/OTA payment, never a "voucher difference" we posted)
 * are reversed; whatever is then still short is topped up as the voucher
 * difference. Nothing is reversed when there is no credit to explain.
 */
export function paiseAdjustmentsToReverse(balanceAfterPaise: number, tiny: readonly PaiseAdjustment[]): string[] {
  if (balanceAfterPaise >= 0 || -balanceAfterPaise > MAX_PAISE_GAP) return [];
  return tiny
    .filter((p) => p.amountPaise > 0 && p.amountPaise <= MAX_PAISE_GAP && !/voucher difference/i.test(p.reference ?? ""))
    .map((p) => p.id);
}

const ROUND_OFF = /^round[ -]?off/i;

/**
 * Which live folio lines a voucher of `source` speaks for:
 *  - nights: ROOM lines sold through that OTA (the night's own channel — a direct
 *    extension's nights are never re-priced to an OTA voucher);
 *  - round-offs: small "Round off" lines that sit on that OTA's OWN bill (the
 *    round-off has no channel; bill-parts puts it on the OTA bill when the Direct
 *    bill has no real charges). A single-bill OTA (Booking.com) shares the Direct
 *    bill with the extras, so its round-off is left alone.
 */
export function voucherLines<L extends PartLine & LedgerLine>(lines: readonly L[], ctx: PartContext, source: string): { nights: L[]; roundOffs: L[] } {
  const byId = new Map(lines.map((l) => [l.id, l]));
  const parts = assignParts(lines, ctx);
  const otaPart = partOfSource(source);
  const live = activeLines(lines);
  return {
    nights: live.filter((l) => l.type === "ROOM" && lineSource(l, byId, ctx) === source),
    roundOffs: otaPart === DIRECT_PART ? [] : live.filter((l) => l.type === "MISC" && ROUND_OFF.test((l.description ?? "").trim()) && parts.get(l.id) === otaPart),
  };
}
