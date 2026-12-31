/**
 * Shared GST tax lib — created for 19-POS (T-4).
 *
 * A pure, dependency-light GST split for on-premise / point-of-consumption
 * supplies, mirroring `business-rules.md` §10–13 and the exact rounding 06 uses
 * in `src/features/billing/domain/gst.ts`.
 *
 * WHY THIS EXISTS SEPARATELY FROM 06:
 *   06's `features/billing/domain/gst.ts` computes the folio/invoice GST WITH
 *   this module's `computeLineTax` (unified 31 Dec 2026), so the POS preview,
 *   the booking form and the posted folio line can never round differently.
 *
 * PLACE OF SUPPLY: for on-premise supplies (room, F&B, laundry, POS, …) the place
 * of supply is ALWAYS the property's own state (IGST Act §12(4)), so the split is
 * ALWAYS CGST+SGST regardless of the customer's bill-to state. The IGST branch is
 * retained only for 06's rare genuine off-premise supply; POS never takes it.
 */
import Decimal from "decimal.js";

export type GstBreakup = {
  /** Central GST (paise) — half of the rate for an intra-state supply. */
  cgstPaise: number;
  /** State GST (paise) — the other half. */
  sgstPaise: number;
  /** Integrated GST (paise) — the full rate for a genuine inter-state supply. */
  igstPaise: number;
};

/** On-premise / point-of-consumption supply types — place of supply = property state. */
const ON_PREMISE = new Set([
  "ROOM",
  "FOOD",
  "LAUNDRY",
  "AIRPORT_TRANSFER",
  "TAXI",
  "KITCHEN",
  "EXTRA_BED",
  "POS",
]);

/**
 * Place of supply for a charge (business-rules.md §10 / IGST Act §12). On-premise
 * services resolve to the property's state — a Maharashtra bill-to does NOT make a
 * POS/F&B line inter-state. Only a genuine off-premise supply resolves to bill-to.
 */
export function placeOfSupply(
  chargeType: string,
  propertyState: string,
  billToState?: string | null,
): string {
  if (ON_PREMISE.has(chargeType)) return propertyState;
  return billToState ?? propertyState;
}

/**
 * Place of supply for a POS line — ALWAYS the property's state (FR-4). POS is a
 * point-of-consumption service, so this is not a caller argument.
 */
export function placeOfSupplyForPos(propertyState: string): string {
  return propertyState;
}

/** Round a paise value to the nearest whole paisa, half-up (business-rules.md §8). */
export function roundPaiseHalfUp(value: Decimal | number): number {
  const d = value instanceof Decimal ? value : new Decimal(value);
  return d.toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
}

/**
 * GST on one line at the FULL rate, rounded half-up ONCE (06 FR-19, client 31 Dec
 * 2026). This is how OTAs (MakeMyTrip, Goibibo…) compute the tax on their
 * vouchers — ₹2,652.59 × 5% = ₹132.63 — so our bill matches the voucher to the
 * paisa. (Rounding CGST and SGST separately gave 66.31 + 66.31 = ₹132.62.)
 */
export function lineGstPaise(taxablePaise: number, rateBps: number): number {
  return roundPaiseHalfUp(new Decimal(taxablePaise).times(rateBps).div(10_000));
}

/**
 * Intra-state split of a line's GST: CGST = half rounded half-up, SGST = the rest,
 * so CGST + SGST is always exactly the line's GST. With an odd paisa the two
 * halves differ by ₹0.01 (66.32 + 66.31) — the total tax is what is exact.
 */
export function splitIntraStateGst(totalPaise: number): { cgstPaise: number; sgstPaise: number } {
  const cgstPaise = roundPaiseHalfUp(new Decimal(totalPaise).div(2));
  return { cgstPaise, sgstPaise: totalPaise - cgstPaise };
}

/** Taxable + its GST (rounded once) — the all-in price of a line. */
export function grossWithGstPaise(taxablePaise: number, rateBps: number): number {
  return taxablePaise + lineGstPaise(taxablePaise, rateBps);
}

/**
 * Split `taxablePaise` at `rateBps` into CGST/SGST (intra-state) or IGST
 * (inter-state), deciding by place of supply. The line's GST is rounded once and
 * then split (see `lineGstPaise`); 06 uses this same function.
 */
export function computeLineTax(
  taxablePaise: number,
  rateBps: number,
  propertyState: string,
  placeOfSupplyState: string,
): GstBreakup {
  const total = lineGstPaise(taxablePaise, rateBps);
  if (placeOfSupplyState === propertyState) return { ...splitIntraStateGst(total), igstPaise: 0 };
  return { cgstPaise: 0, sgstPaise: 0, igstPaise: total };
}

/** Convenience: split a POS line — always intra-state (CGST+SGST), never IGST. */
export function splitPosGst(taxablePaise: number, rateBps: number, propertyState: string): GstBreakup {
  return computeLineTax(taxablePaise, rateBps, propertyState, placeOfSupplyForPos(propertyState));
}

export type RoundOff = { roundOffPaise: number; totalPaise: number };

/**
 * Round a grand total to the nearest rupee (100 paise), half-up, returning both
 * the signed round-off adjustment and the rounded total (business-rules.md §8;
 * §12 "total in words" is a whole-rupee figure). A ₹315.47 grand → +53 paise
 * round-off → ₹316 shown; ₹315.20 → −20 paise → ₹315.
 */
export function roundOffToRupee(grandTotalPaise: number): RoundOff {
  const rounded = roundPaiseHalfUp(new Decimal(grandTotalPaise).div(100)) * 100;
  return { roundOffPaise: rounded - grandTotalPaise, totalPaise: rounded };
}
