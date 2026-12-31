/**
 * GST computation — 06 T-4 (FR-4/19, AC-3/4/4b/5, business-rules.md §10).
 *
 * The place of supply — NOT the guest's bill-to state — decides intra vs inter.
 * `placeOfSupply()` resolves it (property state for on-premise supplies); then:
 *   place == property state  → CGST + SGST: the line's GST at the full rate is
 *                              rounded half-up ONCE, then split — CGST = half
 *                              (half-up), SGST = the rest (client, 31 Dec 2026:
 *                              bills must match the OTA voucher to the paisa).
 *   place != property state  → IGST (the full rate).
 */
import Decimal from "decimal.js";
import { computeLineTax, grossWithGstPaise } from "@/lib/tax";
import { ROOM_TARIFF_BANDS, roomGstBps } from "@/lib/constants/gst";

/** On-premise / point-of-consumption supplies: place of supply = property state. */
const ON_PREMISE = new Set([
  "ROOM", "FOOD", "LAUNDRY", "AIRPORT_TRANSFER", "TAXI", "KITCHEN", "EXTRA_BED", "POS",
]);

/**
 * Place of supply for a charge (business-rules.md §10 / IGST Act §12). On-premise
 * services are always the property's state — a Maharashtra bill-to does NOT make
 * a room/laundry charge inter-state (AC-4). Only a genuine off-premise supply
 * (e.g. goods dispatched out of state) resolves to the bill-to state (AC-4b).
 */
export function placeOfSupply(
  chargeType: string,
  propertyState: string,
  billToState?: string | null,
): string {
  if (ON_PREMISE.has(chargeType)) return propertyState;
  return billToState ?? propertyState;
}

export function roundPaiseHalfUp(value: Decimal | number): number {
  const d = value instanceof Decimal ? value : new Decimal(value);
  return d.toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
}

export type GstBreakup = { cgstPaise: number; sgstPaise: number; igstPaise: number };

/**
 * Split `amountPaise` at `rateBps` into CGST/SGST or IGST by place of supply.
 * GST is rounded once per line, then split (FR-19 / AC-5).
 */
export function computeGst(
  amountPaise: number,
  rateBps: number,
  propertyState: string,
  placeOfSupplyState: string,
): GstBreakup {
  return computeLineTax(amountPaise, rateBps, propertyState, placeOfSupplyState);
}

/**
 * Back the TAXABLE room rate out of an entered figure. "exclusive" → the figure
 * is already the pre-tax unit (GST adds on top). "inclusive" → the figure is the
 * all-in price the guest pays, so strip GST at the band the taxable value itself
 * falls in (band-aware, like reservations' preTaxRatePaise — both entry points
 * must agree so a room edited from the folio or the booking page matches).
 */
export function preTaxRoomPaise(enteredPaise: number, gstMode: "inclusive" | "exclusive"): number {
  if (gstMode !== "inclusive") return enteredPaise;
  for (const band of ROOM_TARIFF_BANDS) {
    const candidate = roundPaiseHalfUp((enteredPaise * 10_000) / (10_000 + band.bps));
    if (roomGstBps(candidate) === band.bps) return exactInclusive(enteredPaise, band.bps, candidate);
  }
  return roundPaiseHalfUp((enteredPaise * 10_000) / (10_000 + roomGstBps(enteredPaise)));
}

/**
 * The pre-tax value nearest `candidate` whose total (+ GST, rounded once) is
 * EXACTLY the GST-inclusive figure entered — ₹2,400 incl. must bill ₹2,400.00,
 * not ₹2,399.99 (client, 17 Nov 2026). Falls back to `candidate`.
 */
export function exactInclusive(enteredPaise: number, bps: number, candidate: number): number {
  for (const delta of [0, 1, -1, 2, -2]) {
    const c = candidate + delta;
    if (grossWithGstPaise(c, bps) === enteredPaise) return c;
  }
  return candidate;
}
