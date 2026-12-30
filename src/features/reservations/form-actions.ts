"use server";

/**
 * `useActionState` + picker adapters for the booking UI — 03 T-28/T-30.
 *
 * The booking form gathers dates → room → guest → amounts and submits here; this
 * translates the FormData to `createReservation` and redirects to the board on
 * success. Guest lookup for the picker reuses 04's masked search.
 */
import { db } from "@/lib/db";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { createReservation } from "./actions";
import { createGuest } from "@/features/guests/actions";
import { searchGuests } from "@/features/guests/queries";
import { lastStayRate } from "./last-stay-rate";
import { logger } from "@/lib/logger";
import { readVoucherPdf } from "./voucher-pdf";
import { attachVoucherCore } from "./voucher-core";

const BOOKING_SOURCES = ["WALK_IN", "DIRECT", "PHONE", "CORPORATE", "WEBSITE", "BOOKING_COM", "MAKEMYTRIP", "AGODA", "GOIBIBO", "EXPEDIA", "AIRBNB", "TRAVEL_AGENT"] as const;
type BookingSourceValue = (typeof BOOKING_SOURCES)[number];

const SETTLEMENT_INTENTS = ["PAY_AT_HOTEL", "ALREADY_PAID", "UNPAID_ONLINE"] as const;
type SettlementIntentValue = (typeof SETTLEMENT_INTENTS)[number];

export type BookingFormState = { status: "idle" } | { status: "error"; message: string };

function num(formData: FormData, name: string): number {
  const v = formData.get(name);
  return typeof v === "string" && v.trim() !== "" ? Number(v) : 0;
}
function str(formData: FormData, name: string): string {
  const v = formData.get(name);
  return typeof v === "string" ? v.trim() : "";
}

/** Create a booking from the stepper (AC-1/2). Amounts arrive already in paise. */
export async function createReservationFormAction(
  _prev: BookingFormState,
  formData: FormData,
): Promise<BookingFormState> {
  const propertyId = str(formData, "propertyId");
  // One or more rooms — a single room OR the whole 2/3 BHK unit (client req #5).
  // The form submits a comma-separated list in the hidden `roomIds` field, falling
  // back to the legacy single `roomId`.
  const roomIdsRaw = str(formData, "roomIds");
  const roomIds = (roomIdsRaw ? roomIdsRaw.split(",") : [str(formData, "roomId")])
    .map((s) => s.trim())
    .filter(Boolean);
  const guestId = str(formData, "guestId");
  if (!propertyId || roomIds.length === 0 || !guestId) {
    return { status: "error", message: "Pick at least one room and a guest before confirming." };
  }

  const sourceRaw = str(formData, "source");
  const source: BookingSourceValue = (BOOKING_SOURCES as readonly string[]).includes(sourceRaw)
    ? (sourceRaw as BookingSourceValue)
    : "WALK_IN";
  const notes = str(formData, "notes");

  const settlementRaw = str(formData, "settlementIntent");
  const settlementIntent: SettlementIntentValue = (SETTLEMENT_INTENTS as readonly string[]).includes(settlementRaw)
    ? (settlementRaw as SettlementIntentValue)
    : "PAY_AT_HOTEL";

  // Split stay: a JSON list of {roomId, startDate, endDate} from the night picker.
  // Malformed input is dropped here and the schema/booking core re-validates.
  let segments: { roomId: string; startDate: string; endDate: string }[] | undefined;
  const segmentsRaw = str(formData, "segments");
  if (segmentsRaw) {
    try {
      const parsed: unknown = JSON.parse(segmentsRaw);
      if (Array.isArray(parsed) && parsed.length > 0) segments = parsed as typeof segments;
    } catch {
      return { status: "error", message: "The split-stay plan couldn't be read — pick the rooms again." };
    }
  }

  const result = await createReservation({
    propertyId,
    guestId,
    source,
    roomIds,
    ...(segments ? { segments } : {}),
    checkInDate: str(formData, "checkInDate"),
    checkOutDate: str(formData, "checkOutDate"),
    adults: num(formData, "adults") || 1,
    children: num(formData, "children"),
    extraBed: formData.get("extraBed") === "on",
    ratePaise: num(formData, "ratePaise"),
    discountPaise: num(formData, "discountPaise"),
    extraBedPaise: num(formData, "extraBedPaise"),
    taxPaise: num(formData, "taxPaise"),
    advancePaise: num(formData, "advancePaise"),
    ...(str(formData, "advanceMode") ? { advanceMode: str(formData, "advanceMode") as "CASH" } : {}),
    ...(str(formData, "advanceReceivedOn") ? { advanceReceivedOn: str(formData, "advanceReceivedOn") } : {}),
    settlementIntent,
    notes: notes || undefined,
    ...(str(formData, "channelRef") ? { channelRef: str(formData, "channelRef") } : {}),
  });

  if (!result.ok) return { status: "error", message: result.error.message };
  // An uploaded OTA voucher PDF is saved on the new booking (03 FR-OV-4). Best-effort:
  // the booking is already made — a voucher problem never undoes it (it can be
  // attached again from the folio).
  const voucherFile = formData.get("voucherPdf");
  if (voucherFile instanceof Blob && voucherFile.size > 0) {
    try {
      const user = await requireUser();
      const { bytes, voucher } = await readVoucherPdf(voucherFile);
      await attachVoucherCore(user, result.data.id, bytes, voucher);
    } catch (e) {
      logger.warn("booking.voucher_attach_failed", { reservationId: result.data.id, reason: e instanceof Error ? e.message : "unknown" });
    }
  }
  // "Book & check in now" (walk-in) jumps straight into the guided check-in;
  // otherwise land on the board.
  const checkInNow = formData.get("checkInNow") === "true";
  redirect(checkInNow ? `/bookings/${result.data.id}/check-in` : "/bookings");
}

/**
 * Create a guest inline from the booking stepper (walk-in). Creates even on a
 * probable duplicate (`confirmDuplicate`) so the front desk is never blocked;
 * full duplicate resolution lives on the Guests screen.
 */
export async function createGuestForBooking(input: {
  fullName: string;
  mobile: string;
  city?: string;
}): Promise<{ ok: true; guest: GuestPick } | { ok: false; message: string }> {
  const r = await createGuest({
    fullName: input.fullName,
    mobile: input.mobile,
    city: input.city?.trim() || undefined,
    confirmDuplicate: true,
  });
  if (!r.ok) return { ok: false, message: r.error.message };
  return { ok: true, guest: { id: r.data.id, name: r.data.fullName, maskedMobile: null } };
}

export type GuestPick = {
  id: string;
  name: string;
  maskedMobile: string | null;
  /** Staff-only tag + newest remark (04 FR-20) so reception sees a warning before booking. */
  staffTag?: "VIP" | "REGULAR" | "CAUTION" | "DO_NOT_BOOK" | null;
  latestRemark?: string | null;
};

/** Masked guest search for the booking form's guest picker (reuses 04). */
export async function searchGuestsForBooking(query: string): Promise<GuestPick[]> {
  const user = await requireUser();
  if (!query.trim()) return [];
  const { guests } = await searchGuests(user, { query, limit: 8 });
  const ids = guests.map((g) => g.id);
  const [tags, remarks] = ids.length
    ? await Promise.all([
        db.unscoped().guest.findMany({ where: { id: { in: ids }, orgId: user.orgId }, select: { id: true, staffTag: true } }),
        db.unscoped().guestRemark.findMany({ where: { guestId: { in: ids }, orgId: user.orgId, struckAt: null }, orderBy: { createdAt: "desc" }, select: { guestId: true, body: true } }),
      ])
    : [[], []];
  const tagOf = new Map(tags.map((t) => [t.id, t.staffTag]));
  const remarkOf = new Map<string, string>();
  for (const r of remarks) if (!remarkOf.has(r.guestId)) remarkOf.set(r.guestId, r.body);
  return guests.map((g) => ({ id: g.id, name: g.fullName, maskedMobile: g.maskedMobile, staffTag: tagOf.get(g.id) ?? null, latestRemark: remarkOf.get(g.id) ?? null }));
}

export type LastStayPick = { ratePaise: number; code: string; checkInDate: string; propertyName: string; sameProperty: boolean };

/** The guest's last stay rate — the booking form's default rate for a returning guest (FR-RR-1). */
export async function lastStayRateForBooking(input: { guestId: string; propertyId: string }): Promise<LastStayPick | null> {
  const user = await requireUser();
  if (!input.guestId || !input.propertyId) return null;
  try {
    const r = await lastStayRate(user, input);
    return r ? { ...r, checkInDate: r.checkInDate.toISOString().slice(0, 10) } : null;
  } catch {
    return null; // no access / not found → just keep the room's own rate
  }
}
