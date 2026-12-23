/**
 * Billing input schemas (zod) — 06. Every money boundary validated. Amounts are
 * integer paise and must be positive where a positive amount is required (FR-23,
 * AC-25); direction (refund) is a flag, never a sign.
 */
import { z } from "zod";

const positivePaise = z.number().int().positive();
const chargeType = z.enum([
  "ROOM", "FOOD", "LAUNDRY", "AIRPORT_TRANSFER", "TAXI", "KITCHEN",
  "EXTRA_BED", "POS", "MISC",
]);
const paymentMode = z.enum([
  "CASH", "CREDIT_CARD", "DEBIT_CARD", "UPI", "BANK_TRANSFER", "ONLINE", "CORPORATE_CREDIT",
]);

export const postChargeSchema = z.object({
  folioId: z.string().min(1),
  type: chargeType,
  description: z.string().min(1).max(200),
  quantity: z.number().int().positive().default(1),
  unitPaise: positivePaise,
  hsnSac: z.string().max(12).optional(),
  /**
   * Explicit GST rate override (bps). Omit for the type-derived rate (the norm);
   * POS passes the menu item's own rate so a mixed-slab order posts one line per
   * rate at its true rate (19 R-35). Bounded like other rate inputs.
   */
  taxRateBps: z.number().int().min(0).max(5000).optional(),
  placeOfSupplyState: z.string().max(60).optional(),
  businessDate: z.coerce.date().optional(),
});
export type PostChargeInput = z.infer<typeof postChargeSchema>;

export const applyDiscountSchema = z.object({
  folioId: z.string().min(1),
  amountPaise: positivePaise,
  reason: z.string().min(1).max(300),
  mode: z.enum(["PRE_TAX", "FINANCIAL"]).default("PRE_TAX"),
  // GST rate the PRE_TAX discount reverses — 5% (500 bps), matching the current
  // flat GST regime on all charges. (Was 1200/12%, a stale rate that over-reversed
  // GST and under-charged the guest on any room/F&B discount.)
  rateBps: z.number().int().min(0).max(5000).default(500),
});

export const reverseLineSchema = z.object({
  lineId: z.string().min(1),
  reason: z.string().min(1).max(300),
});

/**
 * Room-rate correction: reverse the wrongly-priced room-nights and re-post each
 * one ON ITS OWN NIGHT at the correct per-night rate (client req — OTA bookings
 * that auto-picked the wrong rate). Append-only: reversals + fresh charges,
 * never an edit.
 *
 * `fromNight`/`toNight` bound WHICH nights are corrected, so one stay can carry
 * more than one agreed rate — the real case being an extension negotiated at a
 * different tariff (6→14 Oct at one rate, 14→21 Oct at another). Omit both to
 * correct every priced night, which is what a plain "wrong rate throughout"
 * correction wants. `toNight` is EXCLUSIVE, like a check-out date, so a window
 * reads exactly like a stay range.
 */
export const correctRoomRateSchema = z.object({
  folioId: z.string().min(1),
  newUnitPaise: z.coerce.number().int().min(0).max(100_000_000),
  // Whether the entered rate already INCLUDES GST (strip it) or GST is ADDED on
  // top (exclusive). Defaults to exclusive so any existing caller is unchanged.
  gstMode: z.enum(["inclusive", "exclusive"]).default("exclusive"),
  reason: z.string().max(300).optional(),
  fromNight: z.coerce.date().optional(),
  toNight: z.coerce.date().optional(),
  /** Re-price only these nights (yyyy-mm-dd) — e.g. one channel's nights of a mixed stay. */
  onlyNights: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).optional(),
});
export type CorrectRoomRateInput = z.infer<typeof correctRoomRateSchema>;

export const recordPaymentSchema = z.object({
  folioId: z.string().min(1),
  tenders: z.array(z.object({ mode: paymentMode, amountPaise: positivePaise, reference: z.string().max(100).optional() })).min(1),
  // When given, the tenders MUST sum to it (the take-payment "remaining → 0" gate, AC-8/9).
  expectedTotalPaise: positivePaise.optional(),
  // Day the money came in (property-local yyyy-mm-dd); omitted = today (FR-8a).
  receivedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});
export type RecordPaymentInput = z.infer<typeof recordPaymentSchema>;

export const refundSchema = z.object({
  folioId: z.string().min(1),
  amountPaise: positivePaise,
  mode: paymentMode.default("CASH"),
  reason: z.string().min(1).max(300),
});

/** Optional bill-to details printed on the invoice (FR-MB-2). Blank → omitted. */
const optText = (max: number) => z.string().trim().max(max).optional().transform((v) => (v ? v : undefined));
export const billToFields = {
  customerAddress: optText(300),
  customerState: optText(60),
  customerPhone: optText(20),
  guestName: optText(120),
};

export const generateInvoiceSchema = z.object({
  folioId: z.string().min(1),
  customerName: z.string().min(1).max(200),
  customerGstin: z.string().max(20).optional(),
  billToState: z.string().max(60).optional(),
  ...billToFields,
  /** Typed bill sequence number (FR-RV-3); omitted = next free number. */
  seq: z.coerce.number().int().positive().max(9_999_999).optional(),
  type: z.enum(["TAX_INVOICE", "CREDIT_NOTE"]).default("TAX_INVOICE"),
  cancelsInvoiceId: z.string().optional(),
  /** Which bill of the stay to invoice — "DIRECT" or an OTA source (bill-parts.ts).
   *  Omit for a folio that has only one bill. */
  billPart: z.string().max(20).optional(),
});
export type GenerateInvoiceInput = z.infer<typeof generateInvoiceSchema>;

export const voidInvoiceSchema = z.object({
  invoiceId: z.string().min(1),
  reason: z.string().min(1).max(300),
});

/**
 * Move a credit sitting on one folio onto another folio of the SAME guest
 * journey (a transfer, or an OTA stay continuing direct).
 *
 * Payment lands whole on whichever folio was in front of the cashier, so the
 * earlier leg ends in credit while the later leg still shows a due. The guest has
 * already handed the money over — collecting it again would charge them twice —
 * but check-out gates folio by folio, so the due has to be met on the folio that
 * carries it. This reallocates what was already received; it is not a new
 * collection and never touches a charge, so revenue and GST are untouched.
 */
export const moveFolioCreditSchema = z.object({
  fromFolioId: z.string().min(1),
  toFolioId: z.string().min(1),
  /** Omit to move the whole credit. */
  amountPaise: positivePaise.optional(),
  reason: z.string().max(300).optional(),
});
export type MoveFolioCreditInput = z.infer<typeof moveFolioCreditSchema>;

export const settleCorporateSchema = z.object({
  folioId: z.string().min(1),
  corporateId: z.string().min(1),
});

export const postRoomChargesSchema = z.object({
  propertyId: z.string().min(1),
  businessDate: z.coerce.date(),
});

// Coupons
export const createCouponSchema = z.object({
  code: z.string().min(2).max(40),
  description: z.string().max(200).optional(),
  discountType: z.enum(["PERCENT", "FIXED"]),
  discountBps: z.number().int().min(0).max(10000).optional(),
  discountPaise: z.number().int().min(0).optional(),
  maxDiscountPaise: z.number().int().min(0).optional(),
  minBookingPaise: z.number().int().min(0).default(0),
  validFrom: z.coerce.date(),
  validTo: z.coerce.date(),
  usageLimit: z.number().int().positive().optional(),
  usageLimitPerGuest: z.number().int().positive().default(1),
  appliesToPropertyIds: z.array(z.string()).default([]),
  appliesToCategoryIds: z.array(z.string()).default([]),
});

export const applyCouponSchema = z.object({
  folioId: z.string().min(1),
  code: z.string().min(2).max(40),
  guestId: z.string().min(1),
  bookingPaise: z.number().int().positive(),
  propertyId: z.string().min(1),
  reservationId: z.string().optional(),
});

export const validateCouponSchema = z.object({
  code: z.string().min(2).max(40),
  guestId: z.string().min(1),
  bookingPaise: z.number().int().positive(),
  propertyId: z.string().min(1),
  categoryId: z.string().optional(),
});

/** Correct a payment entered by mistake: cancel it, optionally re-enter it right. */
export const correctPaymentSchema = z.object({
  paymentId: z.string().min(1),
  reason: z.string().trim().min(3, "Say what was wrong (e.g. paid by UPI, not cash).").max(150),
  newMode: z.enum(["CASH", "UPI", "CREDIT_CARD", "DEBIT_CARD", "BANK_TRANSFER", "ONLINE"]).optional(),
  newAmountPaise: z.number().int().positive().optional(),
});
