/**
 * Reservation queries — 03 T-27. Property-scoped, cursor-paginated reads. Callers
 * pass claims explicitly (as in 01/02/04). No PII beyond the guest's name (which
 * front desk must see to run the board).
 */
import { canonicalNationality, isForeignNationality } from "@/lib/nationality";
import { db } from "@/lib/db";
import { authorize, can, hasPermission } from "@/lib/permissions";
import { availabilityGrid, type AvailabilityGrid } from "./availability-grid";
import { resolveStorageAdapter } from "@/lib/storage";
import { NotFoundError } from "@/lib/errors";
import { getGuestProfile } from "@/features/guests/queries";
import { getBalance, folioBalance } from "@/features/billing";
import { priceReservation } from "./domain/pricing";
import { utcEpochDay } from "./internal";
import { tailAllocations } from "./domain/allocations";
import type { SessionClaims } from "@/lib/auth/claims";

export type ReservationListItem = {
  id: string;
  code: string;
  status: string;
  propertyId: string;
  guestId: string;
  guestName: string;
  checkInDate: Date;
  checkOutDate: Date;
  /** The actual moment of check-in (null until checked in) — powers "checked in 2h ago". */
  checkInAt: Date | null;
  /** The actual moment of check-out (null until checked out) — gates "Undo check-out". */
  checkOutAt: Date | null;
  nights: number;
  roomNumbers: string[];
  /** The allocated rooms with ids — lets the room-move card target one room of a group. */
  rooms: { id: string; number: string }[];
  /** Every allocation segment, oldest first — a split stay / mid-stay move shows "R3 24→26, R1 26→28". */
  roomPlan: { number: string; from: string; to: string }[];
  needsAttention: string | null;
  /** Booking's nightly room rate (paise, pre-tax) — powers the "edit room rate" card. */
  ratePaise: number;
  /** #1 off-site booking: the external hotel name/address, else null for a normal stay. */
  externalHotelName: string | null;
  externalHotelAddress: string | null;
  /** Booking source/channel (editable post-check-in). */
  source: string;
  /** Booked-on date (createdAt, yyyy-mm-dd) — editable with the source. */
  bookedOn: string;
  /** Guaranteed late arrival — the room is held, billed from the check-in date. */
  arrivalGuaranteed: boolean;
};

const LIST_SELECT = {
  id: true,
  code: true,
  status: true,
  propertyId: true,
  guestId: true,
  checkInDate: true,
  checkOutDate: true,
  checkInAt: true,
  checkOutAt: true,
  nights: true,
  needsAttention: true,
  ratePaise: true,
  externalHotelName: true,
  externalHotelAddress: true,
  source: true,
  createdAt: true,
  arrivalGuaranteed: true,
  guest: { select: { fullName: true } },
  allocations: { select: { id: true, roomId: true, startDate: true, endDate: true, room: { select: { id: true, number: true } } }, orderBy: { startDate: "asc" } },
} as const;

type Row = {
  id: string;
  code: string;
  status: string;
  propertyId: string;
  guestId: string;
  checkInDate: Date;
  checkOutDate: Date;
  checkInAt: Date | null;
  checkOutAt: Date | null;
  nights: number;
  needsAttention: string | null;
  ratePaise: number;
  externalHotelName: string | null;
  externalHotelAddress: string | null;
  source: string;
  createdAt: Date;
  arrivalGuaranteed: boolean;
  guest: { fullName: string };
  allocations: { id: string; roomId: string; startDate: Date; endDate: Date; room: { id: string; number: string } }[];
};

function toItem(r: Row): ReservationListItem {
  return {
    id: r.id,
    code: r.code,
    status: r.status,
    propertyId: r.propertyId,
    guestId: r.guestId,
    guestName: r.guest.fullName,
    checkInDate: r.checkInDate,
    checkOutDate: r.checkOutDate,
    checkInAt: r.checkInAt,
    checkOutAt: r.checkOutAt,
    nights: r.nights,
    roomNumbers: r.allocations.map((a) => a.room.number),
    // Current room(s) only — after a mid-stay move the old room is history, not movable.
    rooms: tailAllocations(r.allocations, r.checkOutDate).map((a) => ({ id: a.room.id, number: a.room.number })),
    roomPlan: r.allocations.map((a) => ({ number: a.room.number, from: a.startDate.toISOString().slice(0, 10), to: a.endDate.toISOString().slice(0, 10) })),
    needsAttention: r.needsAttention,
    ratePaise: r.ratePaise,
    externalHotelName: r.externalHotelName,
    externalHotelAddress: r.externalHotelAddress,
    source: r.source,
    bookedOn: r.createdAt.toISOString().slice(0, 10),
    arrivalGuaranteed: r.arrivalGuaranteed,
  };
}

export async function listReservations(
  user: SessionClaims,
  input: { propertyId: string; status?: string; cursor?: string; limit?: number },
): Promise<{ reservations: ReservationListItem[]; nextCursor: string | null }> {
  const limit = input.limit ?? 25;
  const rows = (await db.scoped(user).reservation.findMany({
    where: {
      propertyId: input.propertyId,
      ...(input.status ? { status: input.status as never } : {}),
    },
    select: LIST_SELECT,
    // In-house = "who's staying now", so order by the ACTUAL check-in moment
    // (checkInAt, a full timestamp) newest-first — the guest you just checked in
    // is at the top. Other statuses keep the scheduled-date order (checkInDate is
    // date-only, so it can't distinguish same-day check-ins). Intelligent sort.
    orderBy:
      input.status === "IN_HOUSE"
        ? [{ checkInAt: { sort: "desc", nulls: "last" } }, { id: "asc" }]
        : [{ checkInDate: "desc" }, { id: "asc" }],
    take: limit + 1,
    ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
  })) as Row[];

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  return {
    reservations: page.map(toItem),
    nextCursor: hasMore ? (page[page.length - 1]?.id ?? null) : null,
  };
}

/**
 * Reservation search — the 15-search federation shard for bookings (15 FR-1/2).
 * Keyword matches the booking `code` OR the guest's name; optional filters on
 * booking `source` and a check-in date range. Property-scoped, cursor-paginated,
 * indexed (code + checkInDate). No PII beyond the guest name (front-desk need).
 */
export async function searchReservations(
  user: SessionClaims,
  input: {
    keyword?: string;
    source?: string;
    propertyId?: string;
    dateRange?: { from: Date; to: Date };
    cursor?: string;
    limit?: number;
  },
): Promise<{ reservations: ReservationListItem[]; nextCursor: string | null }> {
  const limit = input.limit ?? 25;
  const kw = input.keyword?.trim();
  const rows = (await db.scoped(user).reservation.findMany({
    where: {
      ...(input.propertyId ? { propertyId: input.propertyId } : {}),
      ...(input.source ? { source: input.source as never } : {}),
      ...(input.dateRange ? { checkInDate: { gte: input.dateRange.from, lte: input.dateRange.to } } : {}),
      ...(kw
        ? {
            OR: [
              { code: { contains: kw, mode: "insensitive" } },
              { guest: { fullName: { contains: kw, mode: "insensitive" } } },
            ],
          }
        : {}),
    },
    select: LIST_SELECT,
    orderBy: [{ checkInDate: "desc" }, { id: "asc" }],
    take: limit + 1,
    ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
  })) as Row[];

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  return {
    reservations: page.map(toItem),
    nextCursor: hasMore ? (page[page.length - 1]?.id ?? null) : null,
  };
}

// ---------------------------------------------------------------------------
// Form C / FRRO register (03 T-36, FR-25). Property-scoped, cursor-paginated.
// Exposes NO passport/visa numbers — only nationality (compliance.md). Full ID
// numbers never live on CForm; they stay encrypted on GuestId.
// ---------------------------------------------------------------------------

export type CFormListItem = {
  id: string;
  reservationId: string;
  propertyName: string;
  reservationCode: string;
  guestName: string;
  nationality: string;
  status: string;
  submissionRef: string | null;
  checkInDate: Date;
  checkOutDate: Date;
  hasPdf: boolean;
  createdAt: Date;
};

export async function listCForms(
  user: SessionClaims,
  input: { propertyId: string | string[]; status?: "GENERATED" | "SUBMITTED"; cursor?: string; limit?: number },
): Promise<{ cforms: CFormListItem[]; nextCursor: string | null }> {
  // One property, or a portfolio view across several (owner in "All hotels").
  const ids = Array.isArray(input.propertyId) ? input.propertyId : [input.propertyId];
  for (const id of ids) authorize(user, "reservation:view", id);
  const limit = input.limit ?? 25;
  const rows = await db.scoped(user).cForm.findMany({
    where: {
      propertyId: { in: ids },
      ...(input.status ? { status: input.status } : {}),
    },
    select: {
      id: true,
      nationality: true,
      status: true,
      submissionRef: true,
      pdfObjectKey: true,
      createdAt: true,
      reservationId: true,
      property: { select: { name: true } },
      reservation: { select: { code: true, checkInDate: true, checkOutDate: true, guest: { select: { fullName: true } } } },
    },
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    take: limit + 1,
    ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
  });

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  return {
    cforms: page.map((r) => ({
      id: r.id,
      reservationId: r.reservationId,
      propertyName: r.property.name,
      reservationCode: r.reservation.code,
      guestName: r.reservation.guest.fullName,
      nationality: r.nationality,
      status: r.status,
      submissionRef: r.submissionRef,
      checkInDate: r.reservation.checkInDate,
      checkOutDate: r.reservation.checkOutDate,
      hasPdf: Boolean(r.pdfObjectKey),
      createdAt: r.createdAt,
    })),
    nextCursor: hasMore ? (page[page.length - 1]?.id ?? null) : null,
  };
}

export type MissingCFormItem = {
  reservationId: string;
  code: string;
  guestName: string;
  nationality: string;
  propertyName: string;
  status: string;
  checkInDate: Date;
  checkOutDate: Date;
};

/**
 * Foreign guests who stayed (or are staying) with NO Form C on file (client,
 * 15 Nov 2026 audit: dozens, incl. an in-house French guest). FRRO needs one
 * for every foreign national, so the register lists them with a "Fill Form C"
 * action. In-house first, then the most recent check-outs.
 */
export async function listMissingCForms(user: SessionClaims, propertyIds: string[], sinceDays = 120): Promise<MissingCFormItem[]> {
  for (const id of propertyIds) authorize(user, "reservation:view", id);
  if (propertyIds.length === 0) return [];
  const since = new Date(Date.now() - sinceDays * 86_400_000);
  const rows = await db.scoped(user).reservation.findMany({
    where: {
      propertyId: { in: propertyIds },
      status: { in: ["IN_HOUSE", "CHECKED_OUT"] },
      checkInDate: { gte: since },
      cform: { is: null },
      guest: { nationality: { not: null } },
    },
    select: {
      id: true, code: true, status: true, checkInDate: true, checkOutDate: true,
      guest: { select: { fullName: true, nationality: true } },
      property: { select: { name: true } },
    },
    orderBy: { checkInDate: "desc" },
    take: 300,
  });
  return rows
    .filter((r) => isForeignNationality(r.guest.nationality))
    .sort((a, b) => (a.status === b.status ? 0 : a.status === "IN_HOUSE" ? -1 : 1))
    .map((r) => ({
      reservationId: r.id, code: r.code, guestName: r.guest.fullName, nationality: canonicalNationality(r.guest.nationality) ?? "",
      propertyName: r.property.name, status: r.status, checkInDate: r.checkInDate, checkOutDate: r.checkOutDate,
    }));
}

/** Fetch a Form C PDF's bytes (authorized, non-public — like a payslip). */
export async function getCFormBytes(
  user: SessionClaims,
  cformId: string,
): Promise<{ filename: string; contentType: string; bytes: Buffer }> {
  const cform = await db.scoped(user).cForm.findFirst({
    where: { id: cformId },
    select: { id: true, propertyId: true, pdfObjectKey: true, reservation: { select: { code: true } } },
  });
  if (!cform) throw new NotFoundError("Form C not found.");
  authorize(user, "reservation:view", cform.propertyId);
  if (!cform.pdfObjectKey) throw new NotFoundError("Form C PDF not generated.");
  const bytes = await resolveStorageAdapter().get(cform.pdfObjectKey);
  return { filename: `form-c-${cform.reservation.code}.pdf`, contentType: "application/pdf", bytes };
}

export async function getReservation(
  user: SessionClaims,
  id: string,
): Promise<ReservationListItem | null> {
  const r = (await db.scoped(user).reservation.findFirst({
    where: { id },
    select: LIST_SELECT,
  })) as Row | null;
  return r ? toItem(r) : null;
}

export type StayExtensionItem = { fromDate: Date; toDate: Date; source: string; ratePaise: number };

/** A booking's extensions, oldest first — each with the channel its added nights came through. */
export async function listStayExtensions(user: SessionClaims, reservationId: string): Promise<StayExtensionItem[]> {
  return db.scoped(user).stayExtension.findMany({
    where: { reservationId },
    select: { fromDate: true, toDate: true, source: true, ratePaise: true },
    orderBy: { fromDate: "asc" },
  });
}

// ---------------------------------------------------------------------------
// Check-in wizard context (03 T6) — the richer read the guided flow needs:
// booking + occupancy + settlement intent + live folio balance + the guest's
// masked IDs (so the Identity step knows what's already on file). Composed from
// the guest (04) and billing (06) query surfaces, never a foreign SELECT.
// ---------------------------------------------------------------------------

export type CheckInIdSummary = { id: string; type: string; documentName?: string | null; maskedValue: string | null; hasScan: boolean };

export type CheckInContext = {
  id: string;
  code: string;
  status: string;
  guestId: string;
  guestName: string;
  guestMaskedMobile: string | null;
  guestNationality: string | null;
  roomNumbers: string[];
  checkInDate: Date;
  checkOutDate: Date;
  nights: number;
  adults: number;
  children: number;
  settlementIntent: string;
  folioId: string | null;
  balancePaise: number | null;
  /** Booking-estimate figures (paise) for the payment step — the folio is empty
   *  until room-nights accrue, so collection at check-in works off the estimate. */
  advancePaise: number;
  estimatedTotalPaise: number;
  estimatedBalancePaise: number;
  ids: CheckInIdSummary[];
  /** What the guest record already holds — the details step pre-fills from it
   *  (contacts masked; the raw numbers never reach the browser). */
  guestDetails: CheckInGuestDetails;
  /** Has stayed before — Details is then optional (client, 6 Nov 2026). */
  returningGuest: boolean;
};

export type CheckInGuestDetails = {
  maskedMobile: string | null;
  maskedWhatsapp: string | null;
  maskedEmail: string | null;
  dob: string | null;
  gender: string | null;
  nationality: string | null;
  addressLine: string | null;
  city: string | null;
  state: string | null;
  pincode: string | null;
  country: string | null;
};

type CheckInRow = {
  id: string;
  code: string;
  status: string;
  guestId: string;
  checkInDate: Date;
  checkOutDate: Date;
  nights: number;
  adults: number;
  children: number;
  settlementIntent: string;
  ratePaise: number;
  discountPaise: number;
  extraBedPaise: number;
  otherChargesPaise: number;
  taxPaise: number;
  advancePaise: number;
  guest: { fullName: string; nationality: string | null; _count: { reservations: number } };
  allocations: { room: { number: string } }[];
  folio: { id: string } | null;
};

export async function getCheckInContext(user: SessionClaims, id: string): Promise<CheckInContext | null> {
  const r = (await db.scoped(user).reservation.findFirst({
    where: { id },
    select: {
      id: true,
      code: true,
      status: true,
      guestId: true,
      checkInDate: true,
      checkOutDate: true,
      nights: true,
      adults: true,
      children: true,
      settlementIntent: true,
      ratePaise: true,
      discountPaise: true,
      extraBedPaise: true,
      otherChargesPaise: true,
      taxPaise: true,
      advancePaise: true,
      guest: {
        select: {
          fullName: true,
          nationality: true,
          // Earlier stays → a returning guest (same rule as the check-in gate).
          _count: { select: { reservations: { where: { id: { not: id }, status: { in: ["IN_HOUSE", "CHECKED_OUT"] } } } } },
        },
      },
      allocations: { select: { room: { select: { number: true } } } },
      folio: { select: { id: true } },
    },
  })) as CheckInRow | null;
  if (!r) return null;

  const [profile, balancePaise] = await Promise.all([
    getGuestProfile(user, r.guestId),
    getBalance(user, id),
  ]);

  const bill = priceReservation({
    ratePaise: r.ratePaise,
    nights: r.nights,
    discountPaise: r.discountPaise,
    extraBedPaise: r.extraBedPaise,
    otherChargesPaise: r.otherChargesPaise,
    taxPaise: r.taxPaise,
    advancePaise: r.advancePaise,
  });

  return {
    id: r.id,
    code: r.code,
    status: r.status,
    guestId: r.guestId,
    guestName: r.guest.fullName,
    guestMaskedMobile: profile?.maskedMobile ?? null,
    guestNationality: r.guest.nationality,
    roomNumbers: r.allocations.map((a) => a.room.number),
    checkInDate: r.checkInDate,
    checkOutDate: r.checkOutDate,
    nights: r.nights,
    adults: r.adults,
    children: r.children,
    settlementIntent: r.settlementIntent,
    folioId: r.folio?.id ?? null,
    balancePaise,
    advancePaise: r.advancePaise,
    estimatedTotalPaise: bill.totalPaise,
    estimatedBalancePaise: bill.balancePaise,
    ids: profile?.ids ?? [],
    guestDetails: {
      maskedMobile: profile?.maskedMobile ?? null,
      maskedWhatsapp: profile?.maskedWhatsapp ?? null,
      maskedEmail: profile?.maskedEmail ?? null,
      dob: profile?.dob ?? null,
      gender: profile?.gender ?? null,
      nationality: profile?.nationality ?? r.guest.nationality,
      addressLine: profile?.addressLine ?? null,
      city: profile?.city ?? null,
      state: profile?.state ?? null,
      pincode: profile?.pincode ?? null,
      country: profile?.country ?? null,
    },
    returningGuest: r.guest._count.reservations > 0,
  };
}

/** Today's arrivals (due to check in) and departures (due to check out) (dashboard). */
export async function arrivalsDepartures(
  user: SessionClaims,
  input: { propertyId: string; date: Date },
): Promise<{ arrivals: ReservationListItem[]; departures: ReservationListItem[] }> {
  const day = utcEpochDay(input.date);
  const dayStart = new Date(day * 86_400_000);
  const dayEnd = new Date((day + 1) * 86_400_000);

  const [arrivals, departures] = await Promise.all([
    db.scoped(user).reservation.findMany({
      where: {
        propertyId: input.propertyId,
        status: "CONFIRMED",
        // Today's arrivals + guaranteed late arrivals still to come (their date has passed).
        OR: [{ checkInDate: { gte: dayStart, lt: dayEnd } }, { arrivalGuaranteed: true, checkInDate: { lt: dayStart } }],
      },
      select: LIST_SELECT,
      orderBy: { code: "asc" },
    }) as Promise<Row[]>,
    db.scoped(user).reservation.findMany({
      where: {
        propertyId: input.propertyId,
        status: "IN_HOUSE",
        // Today's departures AND any check-out that was due earlier but never
        // pressed — the night audit no longer extends those (client rule,
        // 15 Nov 2026), so they must stay in front of reception until done.
        checkOutDate: { lt: dayEnd },
      },
      select: LIST_SELECT,
      orderBy: { code: "asc" },
    }) as Promise<Row[]>,
  ]);

  return { arrivals: arrivals.map(toItem), departures: departures.map(toItem) };
}

/**
 * Bookings command-surface aggregates — the counts the front-desk dashboard needs
 * without pulling full lists: status mix, today's arrivals/departures, in-house,
 * OTA needs-attention (oversell), bookings booked this month, and the booking-source
 * mix (where the property's business comes from). Property-scoped; one round-trip
 * of cheap grouped counts, not N list fetches.
 */
export type BookingsOverview = {
  statusCounts: Record<string, number>;
  arrivalsToday: number;
  departuresToday: number;
  inHouse: number;
  needsAttention: number;
  monthBookings: number;
  sourceMix: { source: string; count: number }[];
};

export async function bookingsOverview(
  user: SessionClaims,
  input: { propertyId: string; date: Date },
): Promise<BookingsOverview> {
  authorize(user, "reservation:view", input.propertyId);
  const scoped = db.scoped(user);
  const day = utcEpochDay(input.date);
  const dayStart = new Date(day * 86_400_000);
  const dayEnd = new Date((day + 1) * 86_400_000);
  const monthStart = new Date(Date.UTC(input.date.getUTCFullYear(), input.date.getUTCMonth(), 1));
  const where = { propertyId: input.propertyId };

  const [statusGroups, arrivalsToday, departuresToday, needsAttention, monthBookings, sourceGroups] = await Promise.all([
    scoped.reservation.groupBy({ by: ["status"], where, _count: { _all: true } }),
    scoped.reservation.count({ where: { ...where, status: "CONFIRMED", checkInDate: { gte: dayStart, lt: dayEnd } } }),
    scoped.reservation.count({ where: { ...where, status: "IN_HOUSE", checkOutDate: { gte: dayStart, lt: dayEnd } } }),
    scoped.reservation.count({ where: { ...where, needsAttention: { not: null } } }),
    scoped.reservation.count({ where: { ...where, createdAt: { gte: monthStart } } }),
    // Realised business only — cancelled/no-show don't represent a real source mix.
    scoped.reservation.groupBy({
      by: ["source"],
      where: { ...where, status: { in: ["CONFIRMED", "IN_HOUSE", "CHECKED_OUT"] } },
      _count: { _all: true },
    }),
  ]);

  const statusCounts: Record<string, number> = {};
  for (const g of statusGroups) statusCounts[g.status as string] = g._count._all;

  const sourceMix = sourceGroups
    .map((g) => ({ source: g.source as string, count: g._count._all }))
    .sort((a, b) => b.count - a.count);

  return {
    statusCounts,
    arrivalsToday,
    departuresToday,
    inHouse: statusCounts["IN_HOUSE"] ?? 0,
    needsAttention,
    monthBookings,
    sourceMix,
  };
}

export type CalendarAllocation = {
  roomId: string;
  roomNumber: string;
  reservationId: string;
  code: string;
  guestName: string;
  startDate: Date;
  endDate: Date;
  status: string;
};

/** Allocations overlapping a range — the reservation calendar/tape-chart feed. */
export async function reservationCalendar(
  user: SessionClaims,
  input: { propertyId: string; from: Date; to: Date },
): Promise<CalendarAllocation[]> {
  const rows = await db.scoped(user).roomAllocation.findMany({
    where: {
      propertyId: input.propertyId,
      startDate: { lt: input.to },
      endDate: { gt: input.from },
    },
    select: {
      roomId: true,
      startDate: true,
      endDate: true,
      room: { select: { number: true } },
      reservation: { select: { id: true, status: true, code: true, guest: { select: { fullName: true } } } },
    },
    orderBy: [{ roomId: "asc" }, { startDate: "asc" }],
  });

  return rows.map((a) => ({
    roomId: a.roomId,
    roomNumber: a.room.number,
    reservationId: a.reservation.id,
    code: a.reservation.code,
    guestName: a.reservation.guest.fullName,
    startDate: a.startDate,
    endDate: a.endDate,
    status: a.reservation.status,
  }));
}

export type ReservationGuestPanel = {
  adults: number;
  children: number;
  notes: string | null;
  expectedArrival: string | null;
  guests: { id: string; fullName: string; age: number | null; gender: string | null; relation: string | null }[];
};

/**
 * Occupancy + accompanying guests for a booking's guest-management panel.
 * Property-scoped; `reservation:view` is enforced on the page. The primary guest
 * is on the reservation itself — these are the additional occupants (03 add-ons).
 */
export async function getReservationGuestPanel(
  user: SessionClaims,
  reservationId: string,
): Promise<ReservationGuestPanel | null> {
  const r = await db.scoped(user).reservation.findFirst({
    where: { id: reservationId },
    select: {
      adults: true,
      children: true,
      notes: true,
      expectedArrival: true,
      accompanyingGuests: {
        select: { id: true, fullName: true, age: true, gender: true, relation: true },
        orderBy: { createdAt: "asc" },
      },
    },
  });
  if (!r) return null;
  return { adults: r.adults, children: r.children, notes: r.notes, expectedArrival: r.expectedArrival, guests: r.accompanyingGuests };
}

export type InHouseRow = {
  id: string;
  code: string;
  guestName: string;
  propertyId: string;
  propertyName: string;
  rooms: string;
  adults: number;
  checkInDate: Date;
  checkOutDate: Date;
  balancePaise: number;
};

export type InHousePortfolio = {
  rows: InHouseRow[];
  total: number;
  byProperty: { propertyId: string; propertyName: string; count: number }[];
};

/**
 * Portfolio-wide in-house guests (client req #8): every currently-staying guest
 * across all accessible properties, with property, room(s), dates and the live
 * folio balance (payment status). Ordered by check-in (newest first).
 */
export async function inHousePortfolio(user: SessionClaims, propertyIds: string[]): Promise<InHousePortfolio> {
  authorize(user, "reservation:view", user.activePropertyId);
  if (propertyIds.length === 0) return { rows: [], total: 0, byProperty: [] };

  const rows = await db.scoped(user).reservation.findMany({
    where: { propertyId: { in: propertyIds }, status: "IN_HOUSE" },
    select: {
      id: true, code: true, propertyId: true, adults: true, checkInDate: true, checkOutDate: true,
      guest: { select: { fullName: true } },
      property: { select: { name: true } },
      allocations: { select: { room: { select: { number: true } } } },
      folio: { select: { lines: { select: { amountPaise: true, cgstPaise: true, sgstPaise: true, igstPaise: true } }, payments: { select: { amountPaise: true, isRefund: true } } } },
    },
    orderBy: { checkInDate: "desc" },
  });

  const out: InHouseRow[] = rows.map((r) => ({
    id: r.id,
    code: r.code,
    guestName: r.guest?.fullName ?? "—",
    propertyId: r.propertyId,
    propertyName: r.property?.name ?? "—",
    rooms: r.allocations.map((a) => a.room.number).filter(Boolean).join(", ") || "—",
    adults: r.adults,
    checkInDate: r.checkInDate,
    checkOutDate: r.checkOutDate,
    balancePaise: r.folio ? Number(folioBalance(r.folio.lines, r.folio.payments)) : 0,
  }));

  const counts = new Map<string, { propertyId: string; propertyName: string; count: number }>();
  for (const r of out) {
    const g = counts.get(r.propertyId) ?? { propertyId: r.propertyId, propertyName: r.propertyName, count: 0 };
    g.count += 1;
    counts.set(r.propertyId, g);
  }
  return { rows: out, total: out.length, byProperty: [...counts.values()].sort((a, b) => a.propertyName.localeCompare(b.propertyName)) };
}

export type TodayMovement = {
  id: string;
  code: string;
  guestName: string;
  propertyName: string;
  rooms: string;
  balancePaise: number;
  /** Departures only: the booked check-out date (YYYY-MM-DD) when it has already passed. */
  overdueSince?: string;
};

/**
 * Cross-property arrivals & departures for a given business day — the front-desk
 * command list on the Dashboard (Phase-3 flagship). Arrivals = CONFIRMED checking
 * in today; departures = IN_HOUSE checking out today. Each carries its property and
 * outstanding balance so reception sees who owes before they leave. Property-scoped.
 */
export async function arrivalsDeparturesPortfolio(
  user: SessionClaims,
  propertyIds: string[],
  date: Date,
): Promise<{ arrivals: TodayMovement[]; departures: TodayMovement[] }> {
  authorize(user, "reservation:view", user.activePropertyId);
  if (propertyIds.length === 0) return { arrivals: [], departures: [] };
  const day = utcEpochDay(date);
  const dayStart = new Date(day * 86_400_000);
  const dayEnd = new Date((day + 1) * 86_400_000);
  const select = {
    id: true, code: true, checkOutDate: true,
    guest: { select: { fullName: true } },
    property: { select: { name: true } },
    allocations: { select: { room: { select: { number: true } } } },
    folio: { select: { lines: { select: { amountPaise: true, cgstPaise: true, sgstPaise: true, igstPaise: true } }, payments: { select: { amountPaise: true, isRefund: true } } } },
  } as const;

  const [arrivals, departures] = await Promise.all([
    db.scoped(user).reservation.findMany({ where: { propertyId: { in: propertyIds }, status: "CONFIRMED", OR: [{ checkInDate: { gte: dayStart, lt: dayEnd } }, { arrivalGuaranteed: true, checkInDate: { lt: dayStart } }] }, select, orderBy: { code: "asc" } }),
    // Includes overdue check-outs (booked date passed, never checked out).
    db.scoped(user).reservation.findMany({ where: { propertyId: { in: propertyIds }, status: "IN_HOUSE", checkOutDate: { lt: dayEnd } }, select, orderBy: [{ checkOutDate: "asc" }, { code: "asc" }] }),
  ]);

  const toMovement = (r: (typeof arrivals)[number]): TodayMovement => ({
    id: r.id,
    code: r.code,
    guestName: r.guest?.fullName ?? "—",
    propertyName: r.property?.name ?? "—",
    rooms: r.allocations.map((a) => a.room.number).filter(Boolean).join(", ") || "—",
    balancePaise: r.folio ? Number(folioBalance(r.folio.lines, r.folio.payments)) : 0,
    ...(r.checkOutDate < dayStart ? { overdueSince: r.checkOutDate.toISOString().slice(0, 10) } : {}),
  });

  return { arrivals: arrivals.map(toMovement), departures: departures.map(toMovement) };
}

export type TransferSegment = {
  reservationId: string;
  /** Null when the booking has no folio yet (never checked in). */
  folioId: string | null;
  code: string;
  propertyName: string;
  checkInDate: Date;
  checkOutDate: Date;
  status: string;
  chargesPaise: number; // taxable value (ex-tax)
  taxPaise: number;
  paidPaise: number;
  balancePaise: number;
};
export type TransferStatement = {
  isTransfer: boolean;
  segments: TransferSegment[];
  totalChargesPaise: number;
  totalTaxPaise: number;
  totalPaidPaise: number;
  totalBalancePaise: number;
};

/**
 * Combined statement across a cross-property transfer chain (03). A transfer links
 * an origin booking to its continuation via `transferredFromId`; this walks the
 * whole chain (up to the root, then down) and returns each property segment's folio
 * totals + a grand total, so the guest can be shown ONE bill across both properties
 * while each folio/GST stays per-property. `isTransfer` is false for a normal
 * (single) booking. `folio:view`, property-scoped.
 */
export async function transferStatement(user: SessionClaims, reservationId: string): Promise<TransferStatement> {
  authorize(user, "folio:view", user.activePropertyId);
  const scoped = db.scoped(user);

  // Walk UP to the root of the chain.
  let rootId = reservationId;
  for (let i = 0; i < 10; i++) {
    const r = await scoped.reservation.findFirst({ where: { id: rootId }, select: { transferredFromId: true } });
    if (r?.transferredFromId) rootId = r.transferredFromId; else break;
  }
  // Walk DOWN, collecting every continuation.
  const chain = new Set<string>([rootId]);
  let frontier = [rootId];
  for (let i = 0; i < 10 && frontier.length > 0; i++) {
    const kids = await scoped.reservation.findMany({ where: { transferredFromId: { in: frontier } }, select: { id: true } });
    frontier = kids.map((k) => k.id).filter((id) => !chain.has(id));
    frontier.forEach((id) => chain.add(id));
  }
  const ids = [...chain];

  const resvs = await scoped.reservation.findMany({
    where: { id: { in: ids } },
    select: {
      id: true, code: true, status: true, checkInDate: true, checkOutDate: true,
      property: { select: { name: true } },
      folio: { select: { id: true, lines: { select: { amountPaise: true, cgstPaise: true, sgstPaise: true, igstPaise: true } }, payments: { select: { amountPaise: true, isRefund: true } } } },
    },
    orderBy: { checkInDate: "asc" },
  });

  const segments: TransferSegment[] = resvs.map((r) => {
    const lines = r.folio?.lines ?? [];
    const payments = r.folio?.payments ?? [];
    const chargesPaise = lines.reduce((n, l) => n + Number(l.amountPaise), 0);
    const taxPaise = lines.reduce((n, l) => n + l.cgstPaise + l.sgstPaise + l.igstPaise, 0);
    const paidPaise = payments.reduce((n, p) => n + (p.isRefund ? -Number(p.amountPaise) : Number(p.amountPaise)), 0);
    return {
      reservationId: r.id, folioId: r.folio?.id ?? null, code: r.code, propertyName: r.property?.name ?? "—",
      checkInDate: r.checkInDate, checkOutDate: r.checkOutDate, status: r.status,
      chargesPaise, taxPaise, paidPaise, balancePaise: Number(folioBalance(lines, payments)),
    };
  });

  return {
    isTransfer: segments.length > 1,
    segments,
    totalChargesPaise: segments.reduce((n, s) => n + s.chargesPaise, 0),
    totalTaxPaise: segments.reduce((n, s) => n + s.taxPaise, 0),
    totalPaidPaise: segments.reduce((n, s) => n + s.paidPaise, 0),
    totalBalancePaise: segments.reduce((n, s) => n + s.balancePaise, 0),
  };
}

// Bookings finder (filterable list for the Bookings pages) — see finder-queries.ts.
export { findBookings, type BookingFinderRow, type BookingFinderResult } from "./finder-queries";

/**
 * Room × night availability for a date range (Rooms → Availability). Readable by
 * anyone who sees the room board; guest names only with reservation:view.
 */
export async function roomAvailabilityCalendar(
  user: SessionClaims,
  input: { propertyId: string; from: string; to: string },
): Promise<AvailabilityGrid> {
  authorize(user, "room:view-status", input.propertyId);
  return availabilityGrid(db.scoped(user), { ...input, showGuest: hasPermission(user, "reservation:view") });
}
export type { AvailabilityGrid } from "./availability-grid";

/** The newest OTA voucher attached to a stay (03 FR-OV-5). Money only with report:view-financial. */
export type OtaVoucherView = {
  id: string;
  source: string;
  channelRef: string;
  bookedVia: string | null;
  uploadedAt: Date;
  grossPaise: number;
  roomChargesPaise: number;
  taxPaise: number;
  /** Null when the user can't see financials or the voucher didn't print them. */
  deductions: { commissionPaise: number; gstOnCommissionPaise: number; tcsPaise: number; tdsPaise: number } | null;
  payablePaise: number | null;
  customer: { name: string; address: string | null; gstin: string | null } | null;
  count: number;
};

export async function getOtaVoucher(user: SessionClaims, reservationId: string): Promise<OtaVoucherView | null> {
  const rows = await db.scoped(user).otaVoucherRecord.findMany({
    where: { reservationId },
    orderBy: { createdAt: "desc" },
    take: 20,
  });
  const v = rows[0];
  if (!v) return null;
  authorize(user, "reservation:view", v.propertyId);
  const financial = can(user, "report:view-financial", v.propertyId);
  const n = (x: bigint | null) => (x === null ? null : Number(x));
  const hasDeductions = v.commissionPaise !== null && v.gstOnCommissionPaise !== null && v.tcsPaise !== null && v.tdsPaise !== null;
  return {
    id: v.id,
    source: v.source,
    channelRef: v.channelRef,
    bookedVia: v.bookedVia,
    uploadedAt: v.createdAt,
    grossPaise: Number(v.grossPaise),
    roomChargesPaise: Number(v.roomChargesPaise),
    taxPaise: Number(v.taxPaise),
    deductions: financial && hasDeductions
      ? { commissionPaise: Number(v.commissionPaise), gstOnCommissionPaise: Number(v.gstOnCommissionPaise), tcsPaise: Number(v.tcsPaise), tdsPaise: Number(v.tdsPaise) }
      : null,
    payablePaise: financial ? n(v.payablePaise) : null,
    customer: v.customerName ? { name: v.customerName, address: v.customerAddress, gstin: v.customerGstin } : null,
    count: rows.length,
  };
}
