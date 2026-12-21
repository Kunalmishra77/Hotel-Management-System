/**
 * Reservation input schemas (zod) — 03. Validated at every action boundary
 * (api-conventions.md). Cross-field/date rules that need property config
 * (day-use, past-date — FR-22) live in the actions, not here.
 */
import { canonicalNationality } from "@/lib/nationality";
import { z } from "zod";

const paise = z.number().int().min(0);
const dateInput = z.coerce.date();

export const searchAvailabilitySchema = z.object({
  propertyId: z.string().min(1),
  checkInDate: dateInput,
  checkOutDate: dateInput,
  categoryId: z.string().min(1).optional(),
  adults: z.number().int().min(1).default(1),
  children: z.number().int().min(0).default(0),
});
export type SearchAvailabilityInput = z.infer<typeof searchAvailabilitySchema>;

/** Money + occupancy fields shared by create / hold / channel. */
const bookingFields = {
  propertyId: z.string().min(1),
  guestId: z.string().min(1),
  source: z.enum([
    "DIRECT", "WEBSITE", "PHONE", "WALK_IN",
    "AIRBNB", "BOOKING_COM", "AGODA", "MAKEMYTRIP", "GOIBIBO", "EXPEDIA",
    "CORPORATE", "TRAVEL_AGENT",
  ]),
  checkInDate: dateInput,
  checkOutDate: dateInput,
  adults: z.number().int().min(1).default(1),
  children: z.number().int().min(0).default(0),
  extraBed: z.boolean().default(false),
  ratePaise: paise,
  discountPaise: paise.default(0),
  extraBedPaise: paise.default(0),
  taxPaise: paise.default(0),
  otherChargesPaise: paise.default(0),
  advancePaise: paise.default(0),
  /**
   * How the advance / prepayment was paid. The booking form always asks for it;
   * other callers (channel ingest, imports) may omit it → check-in falls back to
   * ONLINE for "already paid", else CASH.
   */
  advanceMode: z.enum(["CASH", "UPI", "CREDIT_CARD", "DEBIT_CARD", "BANK_TRANSFER", "ONLINE"]).optional(),
  /** The day the advance was paid (property-local). Omitted = today. Never in the
   *  future — checked against the property's today in the booking core. */
  advanceReceivedOn: dateInput.optional(),
  settlementIntent: z.enum(["PAY_AT_HOTEL", "ALREADY_PAID", "UNPAID_ONLINE"]).default("PAY_AT_HOTEL"),
  corporateId: z.string().min(1).optional(),
  travelAgentId: z.string().min(1).optional(),
  expectedArrival: z.string().max(40).optional(),
  notes: z.string().max(1000).optional(),
  /** The OTA's own booking id (e.g. MMT "NH7303…"), filled from a pasted voucher —
   *  one OTA booking is entered once (guarded in createBooking). */
  channelRef: z.string().trim().min(3).max(60).optional(),
};

export const createReservationSchema = z
  .object({
    ...bookingFields,
    // One or more rooms — a group booking allocates all atomically (FR-15).
    roomIds: z.array(z.string().min(1)).min(1),
    // Split stay: one room per night-range, tiling [checkIn, checkOut). When
    // present it replaces "every room for the whole stay"; `roomIds` then lists
    // the distinct rooms used. Validated against the dates in the booking core.
    segments: z
      .array(z.object({ roomId: z.string().min(1), startDate: dateInput, endDate: dateInput }))
      .min(1)
      .max(62)
      .optional(),
  })
  // "Already paid" with no amount is a contradiction the folio cannot express:
  // check-in posts the prepayment only `if (advancePaise > 0)`, so the booking
  // claims the OTA collected the money while no payment row is ever created and
  // the bill shows nothing. Hand-entered OTA stays hit this constantly — the
  // tariff and the prepaid amount are both meant to be typed in, and when they
  // are left at zero the stay silently earns ₹0 and still checks out.
  .refine((v) => v.settlementIntent !== "ALREADY_PAID" || v.advancePaise > 0, {
    message: "Enter how much was already paid — an 'Already paid' booking needs the amount collected.",
    path: ["advancePaise"],
  });
export type CreateReservationInput = z.infer<typeof createReservationSchema>;

/** #1 "Other" off-site stay — a booking recorded at a property we don't run. No
 *  room/availability/folio; just the external hotel name + address + amount. The
 *  owning `propertyId` is a real Woodpecker property (for scope/ownership). */
export const externalStaySchema = z
  .object({
    propertyId: z.string().min(1),
    guestId: z.string().min(1),
    source: z.enum([
      "DIRECT", "WEBSITE", "PHONE", "WALK_IN",
      "AIRBNB", "BOOKING_COM", "AGODA", "MAKEMYTRIP", "GOIBIBO", "EXPEDIA",
      "CORPORATE", "TRAVEL_AGENT",
    ]).default("DIRECT"),
    externalHotelName: z.string().min(1, "Enter the hotel name.").max(200),
    externalHotelAddress: z.string().min(1, "Enter the hotel address.").max(500),
    checkInDate: dateInput,
    checkOutDate: dateInput,
    adults: z.number().int().min(1).default(1),
    children: z.number().int().min(0).default(0),
    amountPaise: paise.default(0),
    notes: z.string().max(1000).optional(),
  })
  .refine((d) => d.checkOutDate > d.checkInDate, {
    message: "Check-out must be after check-in.",
    path: ["checkOutDate"],
  });
export type ExternalStayInput = z.infer<typeof externalStaySchema>;

export const holdReservationSchema = z.object({
  ...bookingFields,
  roomIds: z.array(z.string().min(1)).min(1),
});
export type HoldReservationInput = z.infer<typeof holdReservationSchema>;

export const confirmReservationSchema = z.object({ reservationId: z.string().min(1) });

export const modifyReservationSchema = z.object({
  reservationId: z.string().min(1),
  checkInDate: dateInput.optional(),
  checkOutDate: dateInput.optional(),
  roomId: z.string().min(1).optional(),
});
export type ModifyReservationInput = z.infer<typeof modifyReservationSchema>;

export const cancelReservationSchema = z.object({
  reservationId: z.string().min(1),
  reason: z.string().min(1).max(500),
});

/** Add an accompanying guest (occupant) to an existing booking — no new booking. */
export const addReservationGuestSchema = z.object({
  reservationId: z.string().min(1),
  fullName: z.string().trim().min(1, "Name is required.").max(120),
  age: z.coerce.number().int().min(0).max(120).optional().nullable(),
  gender: z.string().trim().max(20).optional().nullable().or(z.literal("").transform(() => null)),
  relation: z.string().trim().max(40).optional().nullable().or(z.literal("").transform(() => null)),
});
export type AddReservationGuestInput = z.infer<typeof addReservationGuestSchema>;

export const removeReservationGuestSchema = z.object({
  reservationGuestId: z.string().min(1),
});

/** Adjust occupancy counts on a booking (post-booking / during stay). */
export const updateOccupancySchema = z.object({
  reservationId: z.string().min(1),
  adults: z.coerce.number().int().min(1).max(30),
  children: z.coerce.number().int().min(0).max(30),
});

/** Historical stay import (go-live data entry) — a past guest stay for a property. */
const histDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-09-01.");
export const historicalStaySchema = z
  .object({
    propertyId: z.string().min(1, "Select the property where the guest stayed."),
    roomId: z.string().optional().nullable(),
    // A returning guest — reuse this existing guest instead of creating a duplicate.
    guestId: z.string().optional().nullable(),
    // Where the booking came from (Direct, MakeMyTrip, Booking.com, …).
    source: z
      .enum([
        "DIRECT", "WEBSITE", "PHONE", "WALK_IN",
        "AIRBNB", "BOOKING_COM", "AGODA", "MAKEMYTRIP", "GOIBIBO", "EXPEDIA",
        "CORPORATE", "TRAVEL_AGENT",
      ])
      .optional()
      .default("DIRECT"),
    checkInDate: histDate,
    checkOutDate: histDate,
    fullName: z.string().trim().min(1, "Guest name is required.").max(120),
    mobile: z.string().trim().min(1, "Mobile number is required."),
    email: z.string().trim().max(120).optional().nullable(),
    gender: z.string().trim().max(20).optional().nullable(),
    nationality: z.string().trim().max(60).optional().nullable().transform((v) => (v ? canonicalNationality(v) : v)),
    address: z.string().trim().max(200).optional().nullable(),
    city: z.string().trim().max(80).optional().nullable(),
    country: z.string().trim().max(80).optional().nullable(),
    dob: histDate.optional().nullable().or(z.literal("").transform(() => null)),
    idType: z.enum(["AADHAAR", "PASSPORT", "DRIVING_LICENCE", "VOTER_ID", "PAN", "VISA", "OTHER"]).optional().nullable(),
    idNumber: z.string().trim().max(60).optional().nullable(),
    scanBase64: z.string().optional().nullable(),
    scanContentType: z.string().optional().nullable(),
    // Multiple ID documents (one per person sharing the room) — each becomes a
    // GuestId with its own type/number and optional photo.
    ids: z
      .array(
        z.object({
          type: z.enum(["AADHAAR", "PASSPORT", "DRIVING_LICENCE", "VOTER_ID", "PAN", "VISA", "OTHER"]),
          value: z.string().trim().max(60).optional().nullable(),
          scanBase64: z.string().optional().nullable(),
          scanContentType: z.string().optional().nullable(),
        }),
      )
      .max(10)
      .optional()
      .default([]),
    ratePaise: z.coerce.number().int().min(0).max(100_000_000).optional().default(0),
    amountPaidPaise: z.coerce.number().int().min(0).max(100_000_000).optional().default(0),
    // Multiple payments — a guest may pay in parts, each by a different method
    // (e.g. part cash + part UPI), on different dates.
    payments: z
      .array(
        z.object({
          mode: z.enum(["CASH", "UPI", "CREDIT_CARD", "DEBIT_CARD", "BANK_TRANSFER", "ONLINE", "CORPORATE_CREDIT"]),
          amountPaise: z.coerce.number().int().min(1).max(100_000_000),
          reference: z.string().trim().max(80).optional().nullable(),
          receivedAt: histDate.optional().nullable().or(z.literal("").transform(() => null)),
        }),
      )
      .max(20)
      .optional()
      .default([]),
    // Whether the rate/charges the staff enter already include GST (all-in price
    // the guest paid) or GST is added on top. Applies to the room + every extra.
    gstMode: z.enum(["inclusive", "exclusive"]).optional().default("inclusive"),
    // Extra services on the same bill — meals, laundry, cab, etc. Each posts its
    // own GST-correct folio line. Amount follows the same gstMode as the room.
    extraCharges: z
      .array(
        z.object({
          type: z.enum(["FOOD", "LAUNDRY", "AIRPORT_TRANSFER", "TAXI", "EXTRA_BED", "MISC"]),
          description: z.string().trim().max(80).optional().nullable(),
          amountPaise: z.coerce.number().int().min(1).max(100_000_000),
        }),
      )
      .max(20)
      .optional()
      .default([]),
    // Accompanying guests sharing the SAME room + bill (each with their own details).
    accompanyingGuests: z
      .array(
        z.object({
          fullName: z.string().trim().min(1).max(120),
          age: z.coerce.number().int().min(0).max(120).optional().nullable(),
          gender: z.string().trim().max(20).optional().nullable(),
          relation: z.string().trim().max(40).optional().nullable(),
          idType: z.string().trim().max(30).optional().nullable(),
          idNumber: z.string().trim().max(60).optional().nullable(),
        }),
      )
      .max(15)
      .optional()
      .default([]),
  })
  .refine((d) => d.checkOutDate >= d.checkInDate, {
    message: "Check-out must be the same day or after check-in.",
    path: ["checkOutDate"],
  });
export type HistoricalStayInput = z.input<typeof historicalStaySchema>;

/** Correct free-text booking details (notes, expected arrival) any time. */
/** Change a booking's source/channel — allowed in ANY status (e.g. an OTA guest
 *  who walks in and continues as a direct booking after check-in). */
export const changeBookingSourceSchema = z.object({
  reservationId: z.string().min(1),
  source: z.enum([
    "DIRECT", "WEBSITE", "PHONE", "WALK_IN",
    "AIRBNB", "BOOKING_COM", "AGODA", "MAKEMYTRIP", "GOIBIBO", "EXPEDIA",
    "CORPORATE", "TRAVEL_AGENT",
  ]),
  // When the source is corrected, the booked-on date usually changes with it
  // (an OTA booking made weeks ago vs a walk-in booked today). Optional: a
  // yyyy-mm-dd date to set as the booking's booked-on (createdAt) date.
  bookedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

export const updateReservationDetailsSchema = z.object({
  reservationId: z.string().min(1),
  notes: z.string().trim().max(1000).optional().nullable().or(z.literal("").transform(() => null)),
  expectedArrival: z.string().trim().max(40).optional().nullable().or(z.literal("").transform(() => null)),
});

export const reallocateRoomSchema = z.object({
  reservationId: z.string().min(1),
  toRoomId: z.string().min(1).optional(),
  // For a group (multi-room) booking: which of its rooms to move. Required only when
  // the booking has more than one room; a single-room booking ignores it.
  fromRoomId: z.string().min(1).optional(),
});

/**
 * Extend an in-house guest's stay to a later check-out date (03 FR-8),
 * optionally AT A DIFFERENT NIGHTLY RATE.
 *
 * The added nights are routinely negotiated at a new tariff (a long-stay
 * discount, or an OTA stay continuing direct). Previously extend could only bill
 * the added nights at the booking's existing rate, and the only way to change
 * the rate re-priced the WHOLE stay — wiping out the originally agreed earlier
 * nights. So the rate belongs here: it applies to the added nights and to
 * everything posted from now on, never retroactively.
 */
export const extendStaySchema = z.object({
  reservationId: z.string().min(1),
  newCheckOutDate: dateInput,
  /** Nightly rate for the ADDED nights. Omit to keep the booking's current rate. */
  ratePaise: z.coerce.number().int().positive().max(100_000_00).optional(),
  /** Whether `ratePaise` already includes GST (back it out) or GST is added on top. */
  gstMode: z.enum(["inclusive", "exclusive"]).default("exclusive"),
  /**
   * Give the ADDED nights in a different room (03 FR-EX-2, client 20 Dec 2026):
   * when the current room is booked by someone else after check-out, the guest
   * moves to this room for the extra nights. Single-room bookings only. Omit →
   * the current room is stretched (the usual case).
   */
  toRoomId: z.string().min(1).optional(),
  /**
   * Where the ADDED nights were booked (client, 6 Nov 2026) — e.g. an MMT stay
   * extended directly at the desk. Omit → same as the booking's own source.
   */
  source: z.enum([
    "DIRECT", "WEBSITE", "PHONE", "WALK_IN",
    "AIRBNB", "BOOKING_COM", "AGODA", "MAKEMYTRIP", "GOIBIBO", "EXPEDIA",
    "CORPORATE", "TRAVEL_AGENT",
  ]).optional(),
  /**
   * Money for the added nights already received — e.g. the guest re-booked the
   * extra nights on Agoda (prepaid). Omitted → the extra nights are due at the hotel.
   */
  paid: z
    .object({
      amountPaise: z.coerce.number().int().positive(),
      mode: z.enum(["CASH", "UPI", "CREDIT_CARD", "DEBIT_CARD", "BANK_TRANSFER", "ONLINE"]),
      /** Where it was booked/paid, e.g. "Agoda" — kept as the payment reference. */
      via: z.string().trim().max(60).optional(),
    })
    .optional(),
});
export type ExtendStayInput = z.infer<typeof extendStaySchema>;

/**
 * Edit the nightly room rate of a booking after it's created/checked-in. Updates
 * the reservation's rate (so future night-audit/checkout postings use it) and
 * re-posts already-charged room-nights at the new rate. Amount in paise.
 *
 * `fromNight`/`toNight` (exclusive) bound WHICH nights are re-priced, so a stay
 * that legitimately carries two agreed rates — the common "extended at a
 * different tariff" case — can have one period corrected without touching the
 * other. Omit both to re-price the whole stay.
 */
export const setRoomRateSchema = z.object({
  reservationId: z.string().min(1),
  newRatePaise: z.coerce.number().int().positive().max(100_000_00),
  // Whether the entered rate already includes GST (back it out) or GST is added on
  // top. Defaults to exclusive (add-on), matching the live booking path.
  gstMode: z.enum(["inclusive", "exclusive"]).default("exclusive"),
  fromNight: dateInput.optional(),
  toNight: dateInput.optional(),
  /**
   * Stay sold through more than one channel (OTA night + direct extension): the
   * channel whose nights get this rate, or "ALL". Required there unless a night
   * window is given, so a prepaid OTA night is never re-priced by accident.
   */
  channel: z.string().min(1).max(40).optional(),
});
export type SetRoomRateInput = z.infer<typeof setRoomRateSchema>;

/**
 * Transfer an in-house guest to ANOTHER property mid-stay (03). The origin is
 * checked out on `transferDate`; a linked continuation booking is created at
 * `toPropertyId`/`toRoomId` for `transferDate → newCheckOutDate`. Per-property
 * billing is preserved (two folios); a combined statement is shown at checkout.
 */
export const transferPropertySchema = z.object({
  reservationId: z.string().min(1),
  toPropertyId: z.string().min(1),
  toRoomId: z.string().min(1),
  transferDate: dateInput,
  newCheckOutDate: dateInput,
  // Blank = keep the booking's current (pre-tax) rate (client 7 Dec 2026: "same
  // amount should be the option"). A typed rate is GST-inclusive or add-on per gstMode.
  ratePaise: z.number().int().min(0).optional(),
  gstMode: z.enum(["inclusive", "exclusive"]).default("exclusive"),
});
export type TransferPropertyInput = z.infer<typeof transferPropertySchema>;

/**
 * Relocate a NOT-YET-ARRIVED booking (ENQUIRY/CONFIRMED) to another property (03).
 * Unlike a mid-stay transfer this is NOT a split — the guest never stayed at the
 * origin, so the SAME booking simply moves: same dates/guest, a new room at the
 * destination, optionally a new rate. Used when a guest dislikes the property on
 * arrival (before check-in) and should be checked in elsewhere instead.
 */
export const relocatePropertySchema = z.object({
  reservationId: z.string().min(1),
  toPropertyId: z.string().min(1),
  toRoomId: z.string().min(1),
  /** Blank = keep the booked rate (client, 9 Dec 2026). Typed = new rate, read per gstMode. */
  ratePaise: z.number().int().min(0).optional(),
  gstMode: z.enum(["inclusive", "exclusive"]).default("exclusive"),
});
export type RelocatePropertyInput = z.infer<typeof relocatePropertySchema>;

export const checkInSchema = z.object({ reservationId: z.string().min(1) });
export const checkOutSchema = z.object({
  reservationId: z.string().min(1),
  defer: z.boolean().default(false),
  /**
   * Bill exactly the booked dates — no early-departure or overstay adjustment
   * against today. Only for importing PAST stays (go-live import, `data:import`):
   * a 2024 stay checked out "today" was otherwise billed as a two-year overstay,
   * left a balance and stayed IN_HOUSE.
   */
  asBooked: z.boolean().default(false),
  /**
   * The check-out is pressed AFTER the booked date. Default (false): the guest
   * left on the booked date and staff simply forgot — bill to the booked date
   * (client rule, 15 Nov 2026). True: the guest really stayed on — bill every
   * night through today.
   */
  stayedLate: z.boolean().default(false),
  /**
   * Early departure (client, 16 Nov 2026 — Archana, Airbnb prepaid 13 nights,
   * left after 1): "refund" (default) takes the unused nights off and leaves
   * any prepaid excess as a refund due; "retain" keeps the prepaid money as a
   * non-refundable early-departure charge (capped at the prepaid excess, so it
   * never creates a new amount due).
   */
  unusedNights: z.enum(["refund", "retain"]).default("refund"),
});

/** Registration card + e-signature captured during check-in (03 T6). The
 *  signature is a base64 PNG (uploaded to encrypted storage server-side); the
 *  guest snapshot is built server-side from the reservation, never trusted input. */
export const saveRegistrationCardSchema = z.object({
  reservationId: z.string().min(1),
  signatureBase64: z.string().min(1).optional(),
  keyCardRef: z.string().max(60).optional(),
});
export type SaveRegistrationCardInput = z.infer<typeof saveRegistrationCardSchema>;

/** FRRO / Form C for a foreign guest (03 T7). Dates are property-local calendar
 *  dates; passport/visa numbers are NOT sent here (they live on GuestId). */
const optDate = z.coerce.date().optional();
const optStr = z.string().max(120).optional();
export const saveCFormSchema = z.object({
  reservationId: z.string().min(1),
  nationality: z.string().min(1).max(60).transform((v) => canonicalNationality(v) ?? v),
  passportPlaceOfIssue: optStr,
  passportIssueDate: optDate,
  passportExpiryDate: optDate,
  visaType: optStr,
  visaIssueDate: optDate,
  visaExpiryDate: optDate,
  arrivalFromCity: optStr,
  arrivalFromCountry: optStr,
  arrivalInIndiaDate: optDate,
  nextDestination: optStr,
  purposeOfVisit: optStr,
})
  // Dates that contradict each other are a typo, never a real passport/visa.
  .refine((d) => !d.passportIssueDate || !d.passportExpiryDate || d.passportExpiryDate > d.passportIssueDate, {
    message: "Passport expiry must be after its issue date.", path: ["passportExpiryDate"],
  })
  .refine((d) => !d.visaIssueDate || !d.visaExpiryDate || d.visaExpiryDate > d.visaIssueDate, {
    message: "Visa expiry must be after its issue date.", path: ["visaExpiryDate"],
  });
export type SaveCFormInput = z.infer<typeof saveCFormSchema>;

// FRRO submission tracking (03 FR-26). The reference is the e-FRRO portal ack the
// staff paste back after submitting there — a short opaque string, not PII.
export const markCFormSubmittedSchema = z.object({
  cformId: z.string().min(1),
  submissionRef: z.string().trim().min(1).max(64),
});
export type MarkCFormSubmittedInput = z.infer<typeof markCFormSubmittedSchema>;

export const markNoShowsSchema = z.object({
  propertyId: z.string().min(1),
  businessDate: dateInput,
});

export const createFromChannelSchema = z.object({
  ...bookingFields,
  channelRef: z.string().min(1),
  channelAccountId: z.string().min(1).optional(),
  // The channel's room-type maps to a local category; missing → needsAttention.
  categoryId: z.string().min(1).optional(),
  roomIds: z.array(z.string().min(1)).default([]),
});
export type CreateFromChannelInput = z.infer<typeof createFromChannelSchema>;
