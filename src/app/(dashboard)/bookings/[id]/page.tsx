import { OTA_SOURCES } from "@/features/billing";
import { db } from "@/lib/db";
import { isForeignNationality } from "@/lib/nationality";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Link from "next/link";
import { CalendarDays, IndianRupee, ReceiptText, UserCheck } from "lucide-react";
import { requirePermission } from "@/lib/auth/guard";
import { hasPermission } from "@/lib/permissions";
import QRCode from "qrcode";
import { getReservation, getReservationGuestPanel, listStayExtensions, transferStatement } from "@/features/reservations/queries";
import { reviewUrl } from "@/features/feedback/review-token";
import { CombinedStatementCard } from "@/features/reservations/components/combined-statement-card";
import { MoveCreditCard } from "@/features/reservations/components/move-credit-card";
import { getGuestProfile, getGuestRemarks } from "@/features/guests/queries";
import { GuestRemarksCard } from "@/features/guests/components/guest-remarks-card";
import { pendingGuestInfo } from "@/features/reservations/domain/guest-checklist";
import { PendingInfoCard } from "@/features/reservations/components/pending-info-card";
import { ConfirmBookingButton } from "@/features/reservations/components/confirm-booking-button";
import { ReservationGuestsCard } from "@/features/reservations/components/reservation-guests-card";
import { ExtendStayCard } from "@/features/reservations/components/extend-stay-card";
import { ShortenStayCard } from "@/features/reservations/components/shorten-stay-card";
import { SwapRoomCard } from "@/features/reservations/components/swap-room-card";
import { EditRoomRateCard } from "@/features/reservations/components/edit-room-rate-card";
import { BOOKING_SOURCE_LABEL } from "@/lib/constants/company";
import { ChangeSourceCard } from "@/features/reservations/components/change-source-card";
import { CompanyCreditCard } from "@/features/reservations/components/company-credit-card";
import { getCompanyCredit } from "@/features/reservations/company-credit";
import { TransferPropertyCard } from "@/features/reservations/components/transfer-property-card";
import { RelocatePropertyCard } from "@/features/reservations/components/relocate-property-card";
import { stayChannels } from "@/features/reservations/domain/stay-channels";
import { MoveRoomCard } from "@/features/reservations/components/move-room-card";
import { listProperties } from "@/features/properties/queries";
import { CancelBookingButton } from "@/features/reservations/components/cancel-booking-button";
import { CheckOutButton } from "@/features/reservations/components/check-out-button";
import { ReactivateNoShowButton } from "@/features/reservations/components/reactivate-no-show-button";
import { UndoCheckOutButton } from "@/features/reservations/components/undo-checkout-button";
import { canUndoCheckOut } from "@/features/reservations/domain/transitions";
import { LateArrivalCard } from "@/features/reservations/components/late-arrival-card";
import { getBalance } from "@/features/billing";
import { getReservationFolio } from "@/features/billing/queries";
import { getPreArrivalAdvance } from "@/features/reservations/pre-arrival-advance";
import { BookingBillSummary } from "@/features/reservations/components/booking-bill-summary";
import { Badge } from "@/components/ui/badge";
import { Breadcrumb } from "@/components/ui/breadcrumb";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { formatDayMonth, formatINR } from "@/lib/utils";

export const metadata: Metadata = { title: "Booking" };

const STATUS_VARIANT: Record<string, "default" | "secondary" | "success" | "warning" | "destructive"> = {
  ENQUIRY: "secondary",
  CONFIRMED: "warning",
  IN_HOUSE: "success",
  CHECKED_OUT: "default",
  CANCELLED: "destructive",
  NO_SHOW: "destructive",
};

/** 03 T-29 — a single reservation, with a read-only live folio balance. */
export default async function BookingDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePermission("reservation:view");
  const { id } = await params;
  const r = await getReservation(user, id);
  if (!r) notFound();

  const canFolio = hasPermission(user, "folio:view");
  const canConfirm = r.status === "ENQUIRY" && hasPermission(user, "reservation:create");
  const canCheckIn = r.status === "CONFIRMED" && hasPermission(user, "checkin:perform");
  const canCheckOut = r.status === "IN_HOUSE" && hasPermission(user, "checkout:perform");
  // Booked check-out already passed (IST business day) but never pressed.
  const todayIst = new Date(`${new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" })}T00:00:00Z`);
  const checkOutOverdue = r.status === "IN_HOUSE" && r.checkOutDate.getTime() < todayIst.getTime();
  const canManageGuests = hasPermission(user, "reservation:modify");
  const companyCredit = await getCompanyCredit(user, r.id);
  // Cross-property transfer: only for a single-room in-house guest, when the user can
  // both modify the origin and create at a destination, and other properties exist.
  const canTransfer = r.status === "IN_HOUSE" && r.roomNumbers.length === 1 && canManageGuests && hasPermission(user, "reservation:create");
  // Pre-arrival relocation: a not-yet-arrived booking can be moved whole to another
  // property (guest dislikes this one on arrival); no mid-stay split.
  const canRelocate = (r.status === "ENQUIRY" || r.status === "CONFIRMED") && !r.externalHotelName && canManageGuests && hasPermission(user, "reservation:create");
  // Same-property room move / assign: a confirmed/in-house booking can have a room
  // shifted (single OR group — pick which) OR, when it has NO room (an unallocated
  // booking, e.g. a reactivated no-show), be ASSIGNED one. reallocateRoom handles both.
  const canMoveRoom = (r.status === "CONFIRMED" || r.status === "IN_HOUSE") && !r.externalHotelName && canManageGuests;
  const otherProperties = canTransfer || canRelocate ? (await listProperties(user)).map((p) => ({ id: p.id, name: p.name })) : [];
  const transferProperties = canTransfer ? otherProperties : [];
  // Combined bill across a transfer chain (only when this booking is part of one).
  const statement = canFolio ? await transferStatement(user, r.id) : null;
  // Extensions booked through another channel (e.g. an MMT stay extended directly).
  const extensions = (await listStayExtensions(user, r.id)).map((e) => ({
    from: e.fromDate.toISOString().slice(0, 10),
    // An early check-out can end the stay before the extension's last night.
    to: (e.toDate < r.checkOutDate ? e.toDate : r.checkOutDate).toISOString().slice(0, 10),
    source: e.source,
  })).filter((e) => e.to > e.from);
  // Cancellation is a PRE-ARRIVAL action only (domain: IN_HOUSE → only CHECKED_OUT).
  // An in-house guest is checked out / recorded as early departure — never cancelled.
  const canCancel = hasPermission(user, "reservation:cancel") && ["ENQUIRY", "CONFIRMED"].includes(r.status);
  const [balancePaise, guestPanel, billFolio, guestProfile, advance] = await Promise.all([
    canFolio ? getBalance(user, id) : Promise.resolve(null),
    getReservationGuestPanel(user, id),
    canFolio ? getReservationFolio(user, id) : Promise.resolve(null),
    getGuestProfile(user, r.guestId),
    canFolio ? getPreArrivalAdvance(user, id) : Promise.resolve(null),
  ]);
  // Staff remarks + tag on this guest (04 FR-20) — reception sees them on every booking.
  const remarks = await getGuestRemarks(user, r.guestId);

  // Guest feedback QR (#26) — shown while in-house / after checkout so reception can
  // present or print it. Best-effort: a QR hiccup must never break the booking page.
  let feedbackQr: { url: string; dataUrl: string } | null = null;
  if (r.status === "IN_HOUSE" || r.status === "CHECKED_OUT") {
    try {
      const url = reviewUrl(r.id);
      feedbackQr = { url, dataUrl: await QRCode.toDataURL(url, { margin: 1, width: 200 }) };
    } catch {
      feedbackQr = null;
    }
  }

  // Foreign guest who stayed with no Form C on file (client audit, 15 Nov 2026).
  const formCMissing =
    (r.status === "IN_HOUSE" || r.status === "CHECKED_OUT") &&
    isForeignNationality(guestProfile?.nationality) &&
    !(await db.scoped(user).cForm.findFirst({ where: { reservationId: r.id }, select: { id: true } }));

  // Pending guest info/documents (client req #6) — surfaced before checkout so
  // reception collects what's missing. Only shown while the stay is still open.
  const showChecklist = ["ENQUIRY", "CONFIRMED", "IN_HOUSE"].includes(r.status);
  const pending = showChecklist && guestProfile
    ? pendingGuestInfo({
        maskedMobile: guestProfile.maskedMobile,
        maskedEmail: guestProfile.maskedEmail,
        companyName: guestProfile.companyName,
        gstNumber: guestProfile.gstNumber,
        addressLine: guestProfile.addressLine,
        ids: guestProfile.ids,
        balancePaise,
        hasWhatsapp: !!guestProfile.maskedWhatsapp,
        dob: guestProfile.dob,
        gender: guestProfile.gender,
        nationality: guestProfile.nationality,
      })
    : [];

  return (
    <div className="mx-auto w-full max-w-6xl">
      <Breadcrumb
        items={[{ label: "Home", href: "/dashboard" }, { label: "Bookings", href: "/bookings" }, { label: r.code }]}
        className="mb-3"
      />
      <PageHeader
        title={r.guestName}
        description={
          <span className="font-mono text-sm" data-testid="booking-code">
            {r.code}
          </span>
        }
        actions={
          <>
            {canConfirm ? <ConfirmBookingButton reservationId={r.id} /> : null}
            {r.status === "NO_SHOW" && canManageGuests ? <ReactivateNoShowButton reservationId={r.id} /> : null}
            {/* Checked out by mistake while the guest is still staying (client, 13 Dec 2026). */}
            {hasPermission(user, "checkout:perform") && canUndoCheckOut(r.status as never, r.checkOutAt) ? <UndoCheckOutButton reservationId={r.id} /> : null}
            {canCheckIn ? (
              <Button asChild size="sm">
                <Link href={`/bookings/${r.id}/check-in`} data-testid="start-checkin">
                  <UserCheck /> Check in
                </Link>
              </Button>
            ) : null}
            {canCheckOut ? (
              <CheckOutButton
                reservationId={r.id}
                canDefer={hasPermission(user, "folio:defer")}
                overdueSince={checkOutOverdue ? r.checkOutDate.toLocaleDateString("en-IN", { day: "2-digit", month: "short", timeZone: "UTC" }) : undefined}
                leavingEarly={
                  r.status === "IN_HOUSE" && r.checkOutDate.getTime() > todayIst.getTime()
                    ? { until: r.checkOutDate.toLocaleDateString("en-IN", { day: "2-digit", month: "short", timeZone: "UTC" }), ota: OTA_SOURCES.has(r.source) }
                    : undefined
                }
              />
            ) : null}
            {canFolio ? (
              <Button asChild variant={canCheckIn ? "outline" : "default"} size="sm">
                <Link href={`/bookings/${r.id}/folio`} data-testid="open-folio">
                  <ReceiptText /> Folio
                </Link>
              </Button>
            ) : null}
            {/* Guest details are editable while the stay is ACTIVE (fix a mistake at
                or after check-in). Once checked out, the guest profile is view-only. */}
            {hasPermission(user, "guest:manage") && ["ENQUIRY", "CONFIRMED", "IN_HOUSE"].includes(r.status) ? (
              <Button asChild variant="outline" size="sm">
                <Link href={`/guests/${r.guestId}/edit`} data-testid="edit-guest-details">Edit guest details</Link>
              </Button>
            ) : null}
            <Button asChild variant="outline" size="sm">
              <Link href="/bookings">Back</Link>
            </Button>
          </>
        }
      >
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Badge variant={STATUS_VARIANT[r.status] ?? "secondary"} data-testid="booking-status">
            {r.status}
          </Badge>
          {/* Where the booking came from, up top next to the name and id — staff
              no longer scroll to find Direct / Booking.com / MMT (client, 11 Dec 2026). */}
          <Badge variant="outline" className="text-sm font-semibold" data-testid="booking-source">
            {BOOKING_SOURCE_LABEL[r.source] ?? r.source}
          </Badge>
        </div>
      </PageHeader>

      {/* Two-column dashboard: main content fills the width, a summary rail on the
          right (sticky on desktop). Single column on phone/tablet. */}
      <div className="grid gap-4 lg:grid-cols-3">
        {/* ---- Main column ---- */}
        <div className="space-y-4 lg:col-span-2">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center gap-2 text-base [&_svg]:size-4 [&_svg]:text-primary">
                <CalendarDays /> Stay
              </CardTitle>
            </CardHeader>
            <CardContent className="grid gap-x-6 gap-y-1.5 text-sm sm:grid-cols-2">
              {r.externalHotelName ? (
                <p className="sm:col-span-2">
                  <span className="text-muted-foreground">Off-site property:</span>{" "}
                  <span className="font-medium">{r.externalHotelName}</span>
                  {r.externalHotelAddress ? <span className="text-muted-foreground"> · {r.externalHotelAddress}</span> : null}
                </p>
              ) : (
                <p>
                  <span className="text-muted-foreground">Rooms:</span>{" "}
                  {/* Split stay / mid-stay move: show which room for which nights. */}
                  {new Set(r.roomPlan.map((p) => p.from)).size > 1 ? (
                    <span className="font-mono" data-testid="room-plan">
                      {r.roomPlan.map((p) => `${p.number} (${formatDayMonth(new Date(`${p.from}T00:00:00Z`))}→${formatDayMonth(new Date(`${p.to}T00:00:00Z`))})`).join(" · ")}
                    </span>
                  ) : (
                    <span className="font-mono">{r.roomNumbers.join(", ") || "Unallocated"}</span>
                  )}
                </p>
              )}
              <p>
                <span className="text-muted-foreground">Dates:</span> {formatDayMonth(r.checkInDate)} →{" "}
                {formatDayMonth(r.checkOutDate)} · {r.nights} night(s)
              </p>
              {r.needsAttention ? <p className="text-destructive sm:col-span-2">Needs attention: {r.needsAttention}</p> : null}
            </CardContent>
          </Card>

          {/* Guaranteed late arrival (client, 12 Nov): offered once the check-in day has
              come (or the booking was no-showed), so a guest who calls to say "still
              coming, bill me from the booked date" keeps the booking and its room. */}
          {formCMissing ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/40 bg-destructive/5 p-4" data-testid="booking-cform-missing">
              <p className="text-sm">
                <strong className="text-destructive">Form C not filed.</strong> {guestProfile?.nationality} national — FRRO needs a Form C for this stay.
              </p>
              {hasPermission(user, "checkin:perform") ? (
                <Button asChild size="sm"><Link href={`/bookings/${r.id}/form-c`}>Fill Form C</Link></Button>
              ) : null}
            </div>
          ) : null}

          {canManageGuests && !r.externalHotelName && (r.status === "NO_SHOW" || (r.status === "CONFIRMED" && (r.arrivalGuaranteed || r.checkInDate.toISOString().slice(0, 10) <= new Date().toISOString().slice(0, 10)))) ? (
            <LateArrivalCard reservationId={r.id} status={r.status} guaranteed={r.arrivalGuaranteed} checkInDate={r.checkInDate.toISOString().slice(0, 10)} hasRoom={r.roomNumbers.length > 0} />
          ) : null}

          {(r.status === "IN_HOUSE" || r.status === "CONFIRMED") && canManageGuests && !r.externalHotelName && r.roomNumbers.length > 0 ? (
            <ExtendStayCard reservationId={r.id} checkOutDate={r.checkOutDate.toISOString().slice(0, 10)} currentRatePaise={billFolio?.billedRatePaise ?? r.ratePaise} bookingSource={r.source} />
          ) : null}

          {/* In-house guest leaving before the booked date: move the check-out now so
              the room is sellable for the unused nights (client, 15 Nov 2026). */}
          {r.status === "IN_HOUSE" && canManageGuests && !r.externalHotelName && r.roomNumbers.length > 0 ? (
            <ShortenStayCard reservationId={r.id} checkInDate={r.checkInDate.toISOString().slice(0, 10)} checkOutDate={r.checkOutDate.toISOString().slice(0, 10)} />
          ) : null}

          {/* A not-yet-arrived guest can swap rooms (whole unit, like for like) with
              another booking that isn't in-house — any property. */}
          {(r.status === "CONFIRMED" || r.status === "ENQUIRY" || r.status === "IN_HOUSE") && canManageGuests && !r.externalHotelName && r.rooms.length > 0 ? (
            <SwapRoomCard
              reservationId={r.id}
              guestName={r.guestName}
              inHouse={r.status === "IN_HOUSE"}
              rooms={r.rooms.map((x) => x.number).join(" + ")}
              roomCount={r.rooms.length}
              propertyName={(await listProperties(user)).find((p) => p.id === r.propertyId)?.name ?? ""}
              checkIn={r.checkInDate.toISOString().slice(0, 10)}
              checkOut={r.checkOutDate.toISOString().slice(0, 10)}
            />
          ) : null}

          {["ENQUIRY", "CONFIRMED", "IN_HOUSE", "CHECKED_OUT"].includes(r.status) && canManageGuests ? (
            <EditRoomRateCard
              reservationId={r.id}
              currentRatePaise={r.ratePaise}
              stayFrom={r.checkInDate.toISOString().slice(0, 10)}
              stayTo={r.checkOutDate.toISOString().slice(0, 10)}
              channels={stayChannels(r.source, extensions.map((e) => ({ fromDate: new Date(e.from), toDate: new Date(e.to), source: e.source })), r.checkInDate, r.checkOutDate)}
            />
          ) : null}

          {canManageGuests && !r.externalHotelName ? (
            <ChangeSourceCard reservationId={r.id} currentSource={r.source} currentBookedOn={r.bookedOn} extensions={extensions} />
          ) : null}

          {canManageGuests && !r.externalHotelName && r.status !== "CANCELLED" && r.status !== "NO_SHOW" ? (
            <CompanyCreditCard reservationId={r.id} company={companyCredit} />
          ) : null}

          {statement?.isTransfer ? <CombinedStatementCard statement={statement} /> : null}

          {/* A split stay is paid once but billed per leg, so the paying leg can
              sit in credit while this one still shows a due — and check-out gates
              folio by folio. Offer the move only when that is actually the case. */}
          {(() => {
            if (!statement?.isTransfer || !canManageGuests) return null;
            const here = statement.segments.find((s) => s.reservationId === r.id);
            if (!here?.folioId || here.balancePaise <= 0) return null;
            const credited = statement.segments.find((s) => s.folioId && s.reservationId !== r.id && s.balancePaise < 0);
            if (!credited?.folioId) return null;
            return (
              <MoveCreditCard
                fromFolioId={credited.folioId}
                toFolioId={here.folioId}
                fromCode={credited.code}
                creditPaise={-credited.balancePaise}
                duePaise={here.balancePaise}
              />
            );
          })()}

          {canTransfer && transferProperties.length > 1 ? (
            <TransferPropertyCard
              reservationId={r.id}
              currentPropertyId={r.propertyId}
              checkInDate={r.checkInDate.toISOString().slice(0, 10)}
              checkOutDate={r.checkOutDate.toISOString().slice(0, 10)}
              currentRatePaise={billFolio?.billedRatePaise ?? r.ratePaise}
              properties={transferProperties}
            />
          ) : null}

          {canRelocate && otherProperties.length > 1 ? (
            <RelocatePropertyCard
              reservationId={r.id}
              currentPropertyId={r.propertyId}
              checkInDate={r.checkInDate.toISOString().slice(0, 10)}
              checkOutDate={r.checkOutDate.toISOString().slice(0, 10)}
              nights={r.nights}
              currentRatePaise={r.ratePaise}
              properties={otherProperties}
            />
          ) : null}

          {canMoveRoom ? (
            <MoveRoomCard
              reservationId={r.id}
              propertyId={r.propertyId}
              checkInDate={r.checkInDate.toISOString().slice(0, 10)}
              checkOutDate={r.checkOutDate.toISOString().slice(0, 10)}
              currentRooms={r.rooms}
            />
          ) : null}

          {billFolio ? (
            <BookingBillSummary folio={billFolio} reservationId={r.id} canManageFolio={hasPermission(user, "folio:charge")} />
          ) : null}

          {guestPanel ? (
            <ReservationGuestsCard
              reservationId={r.id}
              status={r.status}
              adults={guestPanel.adults}
              childCount={guestPanel.children}
              guests={guestPanel.guests}
              notes={guestPanel.notes}
              expectedArrival={guestPanel.expectedArrival}
              canManage={canManageGuests}
            />
          ) : null}

          {canCancel ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3">
              <span className="text-sm text-muted-foreground">Cancel this booking (guest cancelled by phone/online).</span>
              <CancelBookingButton reservationId={r.id} />
            </div>
          ) : null}
        </div>

        {/* ---- Summary rail ---- */}
        <div className="space-y-4 lg:sticky lg:top-2 lg:self-start">
          {canFolio ? (
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="flex items-center gap-2 text-base [&_svg]:size-4 [&_svg]:text-primary">
                  <IndianRupee /> Folio
                </CardTitle>
              </CardHeader>
              <CardContent>
                {advance ? (
                  // The advance reaches the folio only at check-in — until then the
                  // folio reads ₹0, so show what was taken and what is still due.
                  <div className="space-y-1" data-testid="pre-arrival-advance">
                    <p className="text-xs uppercase tracking-wide text-muted-foreground">Advance received</p>
                    <p className="font-display text-3xl font-bold tabular text-success">
                      {formatINR(advance.advancePaise)}
                      {advance.mode ? <span className="ml-2 text-sm font-medium text-muted-foreground">{advance.mode}</span> : null}
                      {advance.receivedOn ? (
                        <span className="ml-2 text-sm font-medium text-muted-foreground" data-testid="advance-paid-on">
                          on {advance.receivedOn.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}
                        </span>
                      ) : null}
                    </p>
                    <p className="text-sm text-muted-foreground">
                      Stay total {formatINR(advance.estimatedTotalPaise)} · <span className="font-medium text-foreground">{formatINR(advance.dueAtCheckInPaise)} to collect at check-in</span>
                    </p>
                    <p className="text-xs text-muted-foreground">The advance goes into the bill automatically at check-in.</p>
                    <Button asChild variant="outline" size="sm" className="mt-3 w-full">
                      <Link href={`/bookings/${r.id}/folio`}>Open folio</Link>
                    </Button>
                  </div>
                ) : balancePaise === null ? (
                  <p className="text-sm text-muted-foreground">No folio yet — one is created at check-in.</p>
                ) : (
                  <>
                    <p className="text-xs uppercase tracking-wide text-muted-foreground">Balance due</p>
                    <p
                      className={`font-display text-3xl font-bold tabular ${balancePaise > 0 ? "text-warning" : "text-success"}`}
                    >
                      {formatINR(balancePaise)}
                    </p>
                    <Button asChild variant="outline" size="sm" className="mt-3 w-full">
                      <Link href={`/bookings/${r.id}/folio`}>Open folio</Link>
                    </Button>
                  </>
                )}
              </CardContent>
            </Card>
          ) : null}

          {remarks ? (
            <GuestRemarksCard guestId={r.guestId} reservationId={r.id} view={remarks} canManage={hasPermission(user, "guest:manage")} />
          ) : null}

          {pending.length > 0 && guestProfile ? (
            <PendingInfoCard
              guestId={r.guestId}
              reservationId={r.id}
              items={pending}
              stayStatus={r.status}
              canEdit={hasPermission(user, "guest:manage")}
              address={{ addressLine: guestProfile.addressLine, city: guestProfile.city, state: guestProfile.state, pincode: guestProfile.pincode, country: guestProfile.country }}
              existingIdType={guestProfile.ids.find((i) => !i.hasScan)?.type ?? null}
            />
          ) : null}

          {feedbackQr ? (
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="flex items-center gap-2 text-base">Guest feedback QR</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col items-start gap-3">
                {/* eslint-disable-next-line @next/next/no-img-element -- server-generated data-URL QR */}
                <img src={feedbackQr.dataUrl} alt="Scan to leave feedback" className="size-32 rounded-lg border bg-white p-1" />
                <div className="min-w-0 space-y-1.5 text-sm">
                  <p className="text-muted-foreground">Show or print this for the guest to scan at / after check-out — a 30-second review that nudges a direct booking next time.</p>
                  <a href={feedbackQr.url} target="_blank" rel="noopener noreferrer" className="inline-block break-all font-medium text-primary underline-offset-4 hover:underline">{feedbackQr.url}</a>
                </div>
              </CardContent>
            </Card>
          ) : null}
        </div>
      </div>
    </div>
  );
}
