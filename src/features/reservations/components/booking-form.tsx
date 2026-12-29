"use client";

/**
 * Booking stepper — 03 T-28 (AC-1/2/4). Dates+occupancy → pick a free room →
 * pick the guest → amounts, with a LIVE bill preview that recomputes on every
 * change via the same `priceReservation` the server uses (one definition of the
 * money). Mobile-first: numeric keypads, ≥44px actions. Amounts are entered in ₹
 * and submitted as integer paise in hidden fields.
 */
import { STAFF_TAG_LABEL } from "@/features/guests/domain/staff-tag";
import { useEffect, useState, useTransition, useActionState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { roomGstBps, gstBpsForCharge } from "@/lib/constants/gst";
import { nights as computeNights } from "../domain/nights";
import { preTaxRatePaise, rateEntryFor } from "../domain/pricing";
import { searchAvailability, searchAvailabilityGrid } from "../availability-action";
import type { AvailabilityGrid } from "../availability-grid";
import { segmentsFromPicks, type NightPicks } from "../domain/split-stay";
import { SplitStayPicker } from "./split-stay-picker";
import { PaymentModeSelect } from "@/components/forms/payment-mode-select";
import {
  createGuestForBooking,
  createReservationFormAction,
  searchGuestsForBooking,
  lastStayRateForBooking,
  type BookingFormState,
  type LastStayPick,
  type GuestPick,
} from "../form-actions";
import type { AvailableRoom } from "../availability";
import { countryFromPhone } from "@/lib/phone-country";
import { OtaVoucherPaste } from "./ota-voucher-paste";
import type { OtaVoucher } from "../domain/ota-voucher";

type Category = { id: string; name: string; propertyId: string };
type PropertyOpt = { id: string; name: string; timezone: string };
const rupees = (paise: number) => `₹${(paise / 100).toLocaleString("en-IN")}`;
const toPaise = (r: number) => Math.round(r * 100);
const INITIAL: BookingFormState = { status: "idle" };

export function BookingForm({
  properties,
  categories,
  defaultPropertyId,
  prefill,
}: {
  properties: PropertyOpt[];
  categories: Category[];
  defaultPropertyId: string;
  /** From Rooms → Find a room: dates (and a room) already chosen. */
  prefill?: { checkInDate: string; checkOutDate: string; roomId?: string };
}) {
  const [propertyId, setPropertyId] = useState(defaultPropertyId);
  const propertyCategories = categories.filter((c) => c.propertyId === propertyId);
  const timezone = properties.find((p) => p.id === propertyId)?.timezone ?? "Asia/Kolkata";
  const [checkInDate, setCheckIn] = useState(prefill?.checkInDate ?? "");
  const [checkOutDate, setCheckOut] = useState(prefill?.checkOutDate ?? "");
  // The room picked in Find a room — selected once the availability search returns it.
  const [pendingRoomId, setPendingRoomId] = useState<string | null>(prefill?.roomId ?? null);
  // Date guards: no past check-in; check-out can be the SAME day (day-use) or later —
  // a guest who arrives and leaves today books check-in = check-out = today.
  const todayStr = new Date().toLocaleDateString("en-CA", { timeZone: timezone });
  const minCheckOutStr = checkInDate || todayStr;
  const isDayUse = !!checkInDate && checkOutDate === checkInDate;
  const [adults, setAdults] = useState(2);
  const [children, setChildren] = useState(0);
  // Default to ALL room types — defaulting to the first category hid every other
  // type's free rooms unless staff remembered to change the dropdown.
  const [categoryId, setCategoryId] = useState("");
  const [rooms, setRooms] = useState<AvailableRoom[] | null>(null);
  // Multi-room: a guest can book a single room OR the whole 2/3 BHK unit (all rooms).
  const [selectedRooms, setSelectedRooms] = useState<AvailableRoom[]>([]);
  const [rateTouched, setRateTouched] = useState(false);
  const [searching, startSearch] = useTransition();
  // Split stay: per-night availability + the room picked for each night.
  const [grid, setGrid] = useState<AvailabilityGrid | null>(null);
  const [splitMode, setSplitMode] = useState(false);
  const [picks, setPicks] = useState<NightPicks>({});
  const splitSegments = splitMode && grid ? segmentsFromPicks(grid.nights, picks) : null;

  // Switching property resets the property-dependent picks.
  function onPropertyChange(pid: string) {
    setPropertyId(pid);
    setCategoryId(""); // all room types
    setRooms(null);
    setSelectedRooms([]);
    setRateTouched(false);
    setGrid(null);
    setSplitMode(false);
    setPicks({});
  }

  // A complete split plan books its distinct rooms; the nightly rate defaults to
  // the first room's (one guest in one room each night — not the sum).
  function onPicksChange(next: NightPicks) {
    setPicks(next);
    const segs = grid ? segmentsFromPicks(grid.nights, next) : null;
    if (!segs || !grid) { setSelectedRooms([]); return; }
    const used = [...new Set(segs.map((s) => s.roomId))]
      .map((id) => grid.rooms.find((r) => r.id === id))
      .filter((r): r is NonNullable<typeof r> => !!r)
      .map((r) => ({ id: r.id, number: r.number, categoryId: r.categoryId, categoryName: r.categoryName, baseRatePaise: r.baseRatePaise, floorId: null, floorName: r.floorName }));
    setSelectedRooms(used);
    const first = grid.rooms.find((r) => r.id === segs[0]!.roomId);
    if (!rateTouched && first) applyDefaultRate(1, first.baseRatePaise);
  }
  function onSplitModeChange(v: boolean) {
    setSplitMode(v);
    setSelectedRooms([]);
  }

  // Default the nightly rate to the SUM of the selected rooms' base rates (the whole
  // unit costs the sum of its rooms) until the user overrides it.
  function applySelection(next: AvailableRoom[]) {
    setSelectedRooms(next);
    if (!rateTouched) applyDefaultRate(next.length, next.reduce((n, r) => n + r.baseRatePaise, 0));
  }
  const toggleRoom = (r: AvailableRoom) => {
    if (splitMode) { setSplitMode(false); setPicks({}); applySelection([r]); return; }
    const has = selectedRooms.some((x) => x.id === r.id);
    applySelection(has ? selectedRooms.filter((x) => x.id !== r.id) : [...selectedRooms, r]);
  };
  const selectAll = () => applySelection(rooms ?? []);
  const isSelected = (id: string) => !splitMode && selectedRooms.some((x) => x.id === id);

  // Group free rooms by floor = apartment unit (a 2/3-BHK occupies one floor), so
  // the user can book a whole apartment (one floor) or the whole property (every
  // floor) in one tap — not just room-by-room.
  const floorGroups = (() => {
    if (!rooms) return [] as { floorId: string | null; floorName: string | null; rooms: AvailableRoom[] }[];
    const map = new Map<string, { floorId: string | null; floorName: string | null; rooms: AvailableRoom[] }>();
    for (const r of rooms) {
      const key = r.floorId ?? "__none__";
      const g = map.get(key) ?? { floorId: r.floorId, floorName: r.floorName, rooms: [] };
      g.rooms.push(r);
      map.set(key, g);
    }
    return [...map.values()];
  })();
  const multiFloor = floorGroups.filter((g) => g.rooms.length > 0).length > 1;

  const [source, setSource] = useState("WALK_IN");
  const isOta = ["BOOKING_COM", "MAKEMYTRIP", "AGODA", "GOIBIBO", "EXPEDIA", "AIRBNB", "TRAVEL_AGENT"].includes(source);
  const [settlement, setSettlement] = useState("PAY_AT_HOTEL");
  const [guestQuery, setGuestQuery] = useState("");
  const [guests, setGuests] = useState<GuestPick[]>([]);
  const [guest, setGuest] = useState<GuestPick | null>(null);
  const [, startGuestSearch] = useTransition();

  // Inline "new guest" (walk-in) mode.
  const [newGuest, setNewGuest] = useState(false);
  const [ngName, setNgName] = useState("");
  const [ngMobile, setNgMobile] = useState("");
  const [ngCity, setNgCity] = useState("");
  const [ngErr, setNgErr] = useState<string | null>(null);
  const [creatingGuest, startCreateGuest] = useTransition();

  const createNewGuest = () =>
    startCreateGuest(async () => {
      setNgErr(null);
      const r = await createGuestForBooking({
        fullName: ngName.trim(),
        mobile: ngMobile.trim(),
        city: ngCity.trim() || undefined,
      });
      if (r.ok) {
        setGuest(r.guest);
        setNewGuest(false);
      } else {
        setNgErr(r.message);
      }
    });

  const [rate, setRate] = useState(0);
  const [discount, setDiscount] = useState(0);
  const [extraBed, setExtraBed] = useState(0);
  const [advance, setAdvance] = useState(0);
  // "Already paid" (OTA prepaid) defaults the amount to the whole bill until the
  // operator types a different figure; the mode must always be chosen.
  const [advanceTouched, setAdvanceTouched] = useState(false);
  const [advanceMode, setAdvanceMode] = useState<string>("");
  // The day the guest paid the advance — often before the booking is keyed in
  // (client, 10 Dec 2026). Today by default; never later than today.
  const todayIso = new Date().toLocaleDateString("en-CA");
  const [advanceOn, setAdvanceOn] = useState<string>(todayIso);
  const [gstInclusive, setGstInclusive] = useState(false);

  // A returning guest is booked at their LAST stay's rate by default, not the
  // room's base rate (client, 10 Dec 2026 — FR-RR-1). Only for a single room
  // (a group/whole-unit booking keeps the sum of the rooms' rates); staff can
  // always type a different rate.
  const [lastStay, setLastStay] = useState<LastStayPick | null>(null);
  const [rateFromLastStay, setRateFromLastStay] = useState(false);
  function applyDefaultRate(roomCount: number, baseSumPaise: number, last: LastStayPick | null = lastStay) {
    if (last && roomCount === 1) {
      const e = rateEntryFor(last.ratePaise);
      setGstInclusive(e.gstInclusive);
      setRate(e.enteredPaise / 100);
      setRateFromLastStay(true);
    } else {
      if (rateFromLastStay) setGstInclusive(false);
      setRate(baseSumPaise / 100);
      setRateFromLastStay(false);
    }
  }
  useEffect(() => {
    let live = true;
    const done = (last: LastStayPick | null) => {
      if (!live) return;
      setLastStay(last);
      if (!rateTouched && selectedRooms.length > 0) {
        applyDefaultRate(selectedRooms.length, selectedRooms.reduce((n, r) => n + r.baseRatePaise, 0), last);
      }
    };
    if (!guest) done(null);
    else void lastStayRateForBooking({ guestId: guest.id, propertyId }).then(done);
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refetch only when the guest or property changes
  }, [guest?.id, propertyId]);

  const [state, submit, pending] = useActionState(createReservationFormAction, INITIAL);
  // Filled from a pasted OTA voucher (OtaVoucherPaste).
  const [channelRef, setChannelRef] = useState("");
  const [notes, setNotes] = useState("");
  const [autoSearch, setAutoSearch] = useState(0);

  const nights =
    checkInDate && checkOutDate
      ? computeNights(new Date(`${checkInDate}T00:00:00Z`), new Date(`${checkOutDate}T00:00:00Z`), timezone)
      : 0;

  // GST inclusive vs exclusive (mirrors Data Entry). "Inclusive" → the rate the
  // receptionist typed already contains GST, so we back out the pre-tax value we
  // submit (the server/night-audit adds GST from the band → total = what was
  // typed). "Exclusive" → the rate is pre-tax and GST is added on top. 06 owns the
  // authoritative GST; this is the out-the-door preview.
  const EB_BPS = gstBpsForCharge("EXTRA_BED"); // extra bed GST, config-driven (flat 5%)
  const toTaxable = (enteredPaise: number, bps: number) =>
    gstInclusive ? Math.round((enteredPaise * 10_000) / (10_000 + bps)) : enteredPaise;
  // Band-aware back-out: the room GST rate depends on the pre-tax tariff itself, so
  // an all-in ₹7,875 is ₹7,500 + 5%, not ₹6,673 + 18% (shared with Data Entry).
  const ratePaiseSubmit = preTaxRatePaise(toPaise(rate), gstInclusive ? "inclusive" : "exclusive");
  const roomBps = roomGstBps(ratePaiseSubmit || 1);
  const extraBedPaiseSubmit = toTaxable(toPaise(extraBed), EB_BPS);
  const discountPaise = toPaise(discount);
  const roomTaxable = ratePaiseSubmit * nights;
  // The discount comes off the room before GST (it is on the invoice), so GST is
  // charged on the discounted room value — same as the folio posts at check-in.
  const roomGst = Math.round((Math.max(0, roomTaxable - discountPaise) * roomBps) / 10_000);
  const ebGst = Math.round((extraBedPaiseSubmit * EB_BPS) / 10_000);
  const taxPaise = roomGst + ebGst;
  const totalPaise = roomTaxable + extraBedPaiseSubmit + taxPaise - discountPaise;
  const prepaid = settlement === "ALREADY_PAID";
  const advancePaise = prepaid && !advanceTouched ? Math.max(0, totalPaise) : toPaise(advance);
  const balancePaise = totalPaise - advancePaise;
  const roomEnteredPaise = toPaise(rate) * nights; // what reception typed (all-in if inclusive)

  // Two ways a booking silently earns nothing, both common on hand-entered OTA
  // stays. A ₹0 rate posts ₹0 room-nights, so the stay bills nothing yet still
  // occupies a room — revenue lost, ADR and RevPAR dragged down. And "Already
  // paid" with no amount records no payment at all, because check-in posts the
  // prepayment only when there is one: the booking claims the OTA collected the
  // money while the bill shows neither the charge nor the payment. The server
  // rejects both (`createReservationSchema`); these stop it at the keyboard.
  const rateMissing = toPaise(rate) <= 0;
  const prepaidNeedsAmount = prepaid && advancePaise <= 0;
  // Money taken (advance or prepayment) must say how it was paid.
  const modeMissing = advancePaise > 0 && !advanceMode;
  const moneyIncomplete = rateMissing || prepaidNeedsAmount || modeMissing;
  const onSettlement = (v: string) => {
    setSettlement(v);
    setAdvanceTouched(false);
    if (v === "ALREADY_PAID" && !advanceMode) setAdvanceMode("ONLINE");
    if (v !== "ALREADY_PAID") setAdvance(0);
  };

  const runSearch = () => {
    startSearch(async () => {
      setSelectedRooms([]);
      setRateTouched(false);
      setSplitMode(false);
      setPicks({});
      // Empty category → search ALL free rooms across the property, so a group can
      // pick several rooms (any category) to book together under one guest. The
      // grid adds rooms free for only PART of the stay (split stay).
      const [res, g] = await Promise.all([
        searchAvailability({ propertyId, checkInDate, checkOutDate, categoryId: categoryId || undefined, adults, children }),
        checkOutDate > checkInDate
          ? searchAvailabilityGrid({ propertyId, from: checkInDate, to: checkOutDate, categoryId: categoryId || undefined })
          : Promise.resolve(null),
      ]);
      setRooms(res.ok ? res.data.rooms : []);
      setGrid(g && g.ok ? g.data : null);
    });
  };

  // Pre-filled from Find a room: check availability straight away, then select the room.
  useEffect(() => {
    if (prefill) runSearch();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on open
  }, []);
  useEffect(() => {
    if (!pendingRoomId || !rooms) return;
    const r = rooms.find((x) => x.id === pendingRoomId);
    if (r) applySelection([r]);
    setPendingRoomId(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- react to the search result only
  }, [rooms]);

  const runGuestSearch = (q: string) => {
    setGuestQuery(q);
    startGuestSearch(async () => setGuests(await searchGuestsForBooking(q)));
  };

  // A pasted voucher fills everything it knows; staff still pick the room and
  // confirm the guest. The rate is the voucher's pre-GST room charge per night with
  // GST added on top, so the bill lands on the voucher's gross.
  const applyVoucher = (v: OtaVoucher) => {
    setSource(v.source);
    setCheckIn(v.checkInDate);
    setCheckOut(v.checkOutDate);
    setAdults(v.adults);
    setChildren(v.children);
    setGstInclusive(false);
    setRate(v.ratePaise / 100);
    setRateTouched(true);
    setSettlement(v.prepaid ? "ALREADY_PAID" : "PAY_AT_HOTEL");
    setAdvanceTouched(false);
    setAdvance(0);
    if (v.prepaid) setAdvanceMode("ONLINE");
    setChannelRef(v.channelRef);
    setNotes(`${v.source === "GOIBIBO" ? "Goibibo" : "MakeMyTrip"} ${v.channelRef}${v.pnr ? ` · PNR ${v.pnr}` : ""}`);
    if (v.guestName) { runGuestSearch(v.guestName); setNgName(v.guestName); }
    setAutoSearch((n) => n + 1);
  };
  // After the voucher set the dates, look up free rooms (state is current here).
  useEffect(() => {
    if (autoSearch > 0 && checkInDate && checkOutDate) runSearch();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once per pasted voucher
  }, [autoSearch]);

  return (
    <form action={submit} className="space-y-4" data-testid="booking-form">
      <input type="hidden" name="propertyId" value={propertyId} />
      <input type="hidden" name="checkInDate" value={checkInDate} />
      <input type="hidden" name="checkOutDate" value={checkOutDate} />
      <input type="hidden" name="adults" value={adults} />
      <input type="hidden" name="children" value={children} />
      <input type="hidden" name="roomIds" value={selectedRooms.map((r) => r.id).join(",")} />
      <input type="hidden" name="segments" value={splitSegments ? JSON.stringify(splitSegments) : ""} />
      <input type="hidden" name="guestId" value={guest?.id ?? ""} />
      <input type="hidden" name="ratePaise" value={ratePaiseSubmit} />
      <input type="hidden" name="discountPaise" value={discountPaise} />
      <input type="hidden" name="extraBedPaise" value={extraBedPaiseSubmit} />
      <input type="hidden" name="taxPaise" value={taxPaise} />
      <input type="hidden" name="advancePaise" value={advancePaise} />
      <input type="hidden" name="advanceMode" value={advancePaise > 0 ? advanceMode : ""} />
      <input type="hidden" name="advanceReceivedOn" value={advancePaise > 0 ? advanceOn : ""} />
      <input type="hidden" name="channelRef" value={channelRef} />

      <OtaVoucherPaste onApply={applyVoucher} />

      <Card>
        <CardHeader className="pb-3"><CardTitle className="text-base">Property, dates & occupancy</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <Labeled label="Property">
            <select value={propertyId} onChange={(e) => onPropertyChange(e.target.value)}
              className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm" data-testid="property-select">
              {properties.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </Labeled>
          <div className="grid gap-3 sm:grid-cols-2">
            <Labeled label="Check-in"><Input type="date" min={todayStr} value={checkInDate} onChange={(e) => { const v = e.target.value; setCheckIn(v); if (checkOutDate && v && checkOutDate < v) setCheckOut(""); }} data-testid="checkin-date" /></Labeled>
            <Labeled label="Check-out"><Input type="date" min={minCheckOutStr} value={checkOutDate} onChange={(e) => setCheckOut(e.target.value)} data-testid="checkout-date" />{isDayUse ? <p className="mt-1 text-xs font-medium text-primary">Day-use (same day) — billed as 1 day; room frees the same night.</p> : null}</Labeled>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <Labeled label="Adults"><Input type="number" inputMode="numeric" min={1} value={adults} onChange={(e) => setAdults(Number(e.target.value))} /></Labeled>
            <Labeled label="Children"><Input type="number" inputMode="numeric" min={0} value={children} onChange={(e) => setChildren(Number(e.target.value))} /></Labeled>
            <Labeled label="Room category">
              <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}
                className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm" data-testid="category-select">
                {propertyCategories.length === 0 ? <option value="">No categories</option> : <option value="">Any category — all free rooms (group booking)</option>}
                {propertyCategories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </Labeled>
          </div>
          <Labeled label="Booking source">
            <select
              name="source"
              value={source}
              onChange={(e) => setSource(e.target.value)}
              className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
            >
              <option value="WALK_IN">Walk-in</option>
              <option value="DIRECT">Direct</option>
              <option value="PHONE">Phone / enquiry</option>
              <option value="CORPORATE">Corporate</option>
              <option value="BOOKING_COM">Booking.com</option>
              <option value="MAKEMYTRIP">MakeMyTrip</option>
              <option value="EXPEDIA">Expedia</option>
              <option value="AGODA">Agoda</option>
              <option value="GOIBIBO">Goibibo</option>
              <option value="AIRBNB">Airbnb</option>
              <option value="TRAVEL_AGENT">Travel agent</option>
            </select>
          </Labeled>
          <Button type="button" size="lg" block disabled={!checkInDate || !checkOutDate || searching} onClick={runSearch} data-testid="check-availability">
            {searching ? "Checking…" : "Check availability"}
          </Button>
        </CardContent>
      </Card>

      {rooms !== null && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Free rooms</CardTitle>
          </CardHeader>
          <CardContent>
            {rooms.length === 0 ? (
              <p className="text-sm text-muted-foreground" data-testid="no-availability">
                No single room is free for every night{grid && grid.rooms.some((r) => r.freeNights > 0) ? " — rooms free for part of the stay are listed below; you can split the stay." : "."}
              </p>
            ) : (
              <div className="space-y-3">
                <p className="text-sm text-muted-foreground">
                  Tap a room to book it. <b>Tap several rooms</b> to book them together under one guest (a group / multi-room booking) — or use <b>Select all</b> below. The nightly rate defaults to the sum of the rooms picked.
                </p>
                <ul className="space-y-2" data-testid="room-options">
                  {rooms.map((r) => (
                    <li key={r.id}>
                      <Button type="button" block variant={isSelected(r.id) ? "default" : "outline"} size="lg"
                        onClick={() => toggleRoom(r)}
                        data-testid={`room-option-${r.number}`}>
                        {isSelected(r.id) ? "✓ " : ""}{r.number} · {r.categoryName} · {rupees(r.baseRatePaise)}/night
                      </Button>
                    </li>
                  ))}
                </ul>
                {rooms.length > 1 && (
                  <div className="space-y-2">
                    <p className="text-xs font-medium text-muted-foreground">Quick select</p>
                    <div className="flex flex-wrap items-center gap-2">
                      {/* One apartment = one floor. Show a per-floor button only when
                          the property has more than one apartment/floor free; otherwise
                          the single floor IS the whole apartment (next button). */}
                      {multiFloor &&
                        floorGroups
                          .filter((g) => g.rooms.length > 0)
                          .map((g) => (
                            <Button
                              key={g.floorId ?? "none"}
                              type="button"
                              variant="secondary"
                              size="sm"
                              onClick={() => applySelection(g.rooms)}
                              data-testid={`book-floor-${g.floorId ?? "none"}`}
                            >
                              🏠 Whole apartment{g.floorName ? ` · ${g.floorName} floor` : ""} — {g.rooms.length} rooms
                            </Button>
                          ))}
                      <Button type="button" variant="secondary" size="sm" onClick={selectAll} data-testid="book-whole-unit">
                        {multiFloor ? "🏢 Whole property" : "🏠 Book the whole apartment"} — all {rooms.length} rooms
                      </Button>
                      {selectedRooms.length > 0 && (
                        <button type="button" className="text-xs text-muted-foreground underline" onClick={() => applySelection([])}>Clear</button>
                      )}
                    </div>
                  </div>
                )}
                {selectedRooms.length > 0 && !splitMode && (
                  <p className="rounded-md border bg-muted/40 p-2 text-sm" data-testid="rooms-selected">
                    {selectedRooms.length === 1
                      ? `1 room selected · ${selectedRooms[0]!.number}`
                      : `${selectedRooms.length} rooms selected (whole unit) · ${selectedRooms.map((r) => r.number).join(", ")}`}
                    {" · "}<span className="font-medium">{rupees(selectedRooms.reduce((n, r) => n + r.baseRatePaise, 0))}/night</span>
                  </p>
                )}
              </div>
            )}
            {grid && (
              <div className="mt-3">
                <SplitStayPicker grid={grid} active={splitMode} onActiveChange={onSplitModeChange} picks={picks} onPicksChange={onPicksChange} />
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {selectedRooms.length > 0 && (
        <Card>
          <CardHeader className="pb-3"><CardTitle className="text-base">Guest</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            {guest ? (
              <>
                <p className="rounded-md border bg-muted/40 p-3 text-sm" data-testid="selected-guest">
                  {guest.name} · {guest.maskedMobile ?? "—"}{" "}
                  <button type="button" className="text-primary underline" onClick={() => setGuest(null)}>change</button>
                </p>
                {guest.staffTag || guest.latestRemark ? (
                  <div
                    role="note"
                    className={`rounded-md border p-3 text-sm ${guest.staffTag === "CAUTION" || guest.staffTag === "DO_NOT_BOOK" ? "border-red-400 bg-red-50 text-red-900 dark:bg-red-950/40 dark:text-red-200" : "border-amber-300 bg-amber-50 text-amber-900 dark:bg-amber-950/40 dark:text-amber-200"}`}
                    data-testid="selected-guest-remark"
                  >
                    {guest.staffTag ? <p className="font-semibold">{STAFF_TAG_LABEL[guest.staffTag]}</p> : null}
                    {guest.latestRemark ? <p className="mt-0.5 whitespace-pre-wrap">Staff remark: {guest.latestRemark}</p> : null}
                  </div>
                ) : null}
              </>
            ) : newGuest ? (
              <div className="space-y-3">
                <div className="grid gap-3 sm:grid-cols-3">
                  <Labeled label="Full name">
                    <Input value={ngName} onChange={(e) => setNgName(e.target.value)} placeholder="Guest name" data-testid="new-guest-name" />
                  </Labeled>
                  <Labeled label="Mobile">
                    <Input inputMode="tel" value={ngMobile} onChange={(e) => setNgMobile(e.target.value)} placeholder="98xxxxxxxx or +1 555…" data-testid="new-guest-mobile" />
                    {/* Typed with a country code → the guest's country is set from it. */}
                    {countryFromPhone(ngMobile) ? (
                      <span className="mt-1 block text-xs text-muted-foreground" data-testid="new-guest-country">Country: <span className="font-medium text-foreground">{countryFromPhone(ngMobile)}</span> (from the number)</span>
                    ) : null}
                  </Labeled>
                  <Labeled label="City">
                    <Input value={ngCity} onChange={(e) => setNgCity(e.target.value)} placeholder="City" />
                  </Labeled>
                </div>
                {ngErr && <p role="alert" className="text-sm text-destructive">{ngErr}</p>}
                <div className="flex gap-2">
                  <Button type="button" disabled={!ngName.trim() || !ngMobile.trim() || creatingGuest} onClick={createNewGuest} data-testid="create-guest">
                    {creatingGuest ? "Creating…" : "Create & select"}
                  </Button>
                  <Button type="button" variant="ghost" onClick={() => { setNewGuest(false); setNgErr(null); }}>
                    Back to search
                  </Button>
                </div>
              </div>
            ) : (
              <>
                <Input value={guestQuery} onChange={(e) => runGuestSearch(e.target.value)}
                  placeholder="Search guest by name or mobile" data-testid="guest-search" />
                <ul className="divide-y rounded-md border">
                  {guests.map((g) => (
                    <li key={g.id}>
                      <button type="button" onClick={() => setGuest(g)}
                        className="flex min-h-11 w-full items-center justify-between p-3 text-left hover:bg-muted/50"
                        data-testid={`guest-pick-${g.id}`}>
                        <span>{g.name}{g.staffTag ? <span className={`ml-2 rounded px-1.5 py-0.5 text-xs font-medium ${g.staffTag === "CAUTION" || g.staffTag === "DO_NOT_BOOK" ? "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200" : "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200"}`}>{STAFF_TAG_LABEL[g.staffTag]}</span> : null}</span><span className="text-sm text-muted-foreground">{g.maskedMobile ?? "—"}</span>
                      </button>
                    </li>
                  ))}
                </ul>
                <Button type="button" variant="outline" size="sm" onClick={() => setNewGuest(true)} data-testid="new-guest">
                  + New guest (walk-in)
                </Button>
              </>
            )}
          </CardContent>
        </Card>
      )}

      {selectedRooms.length > 0 && guest && (
        <Card>
          <CardHeader className="pb-3"><CardTitle className="text-base">Charges</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <Labeled label="GST on the rate you enter">
              <div className="flex flex-wrap gap-4 text-sm">
                <label className="flex items-center gap-2">
                  <input type="radio" name="gstMode" checked={!gstInclusive} onChange={() => setGstInclusive(false)} data-testid="gst-exclusive" /> Add GST on top
                </label>
                <label className="flex items-center gap-2">
                  <input type="radio" name="gstMode" checked={gstInclusive} onChange={() => setGstInclusive(true)} data-testid="gst-inclusive" /> Price includes GST
                </label>
              </div>
            </Labeled>
            <div className="grid gap-3 sm:grid-cols-2">
              <Labeled label="Rate/night (₹)">
                <Input type="number" inputMode="decimal" step="0.01" value={rate} onChange={(e) => { setRateTouched(true); setRate(Number(e.target.value)); }} data-testid="rate" />
                {lastStay && selectedRooms.length === 1 && (
                  <p className="mt-1 text-xs text-muted-foreground" data-testid="last-stay-rate">
                    {rateFromLastStay ? "Same rate as" : "Last stay:"} {lastStay.code} ({lastStay.checkInDate}{lastStay.sameProperty ? "" : `, ${lastStay.propertyName}`}) — {rupees(lastStay.ratePaise)}/night + GST.
                    {!rateFromLastStay && (
                      <button type="button" className="ml-1 text-primary underline" onClick={() => { setRateTouched(false); applyDefaultRate(1, 0); }}>Use it</button>
                    )}
                  </p>
                )}
                {isOta && (
                  <p className="mt-1 text-xs font-medium text-amber-700 dark:text-amber-400" data-testid="ota-rate-hint">
                    OTA booking — enter the agreed {source === "MAKEMYTRIP" ? "MakeMyTrip" : source === "BOOKING_COM" ? "Booking.com" : "channel"} rate here, not the default room rate.
                  </p>
                )}
              </Labeled>
              <Labeled label="Discount (₹)"><Input type="number" inputMode="decimal" step="0.01" value={discount} onChange={(e) => setDiscount(Number(e.target.value))} /></Labeled>
              <Labeled label="Extra bed (₹)"><Input type="number" inputMode="decimal" step="0.01" value={extraBed} onChange={(e) => setExtraBed(Number(e.target.value))} /></Labeled>
            </div>
            <div className="space-y-3 rounded-md border p-3" data-testid="booking-payment">
              <Labeled label="Payment">
                <select
                  name="settlementIntent"
                  value={settlement}
                  onChange={(e) => onSettlement(e.target.value)}
                  className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                  data-testid="settlement-intent"
                >
                  <option value="PAY_AT_HOTEL">Pay at hotel — guest pays here (due at check-out)</option>
                  <option value="ALREADY_PAID">Already paid — OTA / prepaid (nothing due)</option>
                  <option value="UNPAID_ONLINE">Unpaid — send online payment link</option>
                </select>
              </Labeled>
              <div className="grid gap-3 sm:grid-cols-2">
                <Labeled label={prepaid ? "Amount paid (₹)" : "Advance received now (₹)"}>
                  <Input
                    type="number" inputMode="decimal" step="0.01" min={0}
                    value={prepaid && !advanceTouched ? totalPaise / 100 : advance}
                    onChange={(e) => { setAdvanceTouched(true); setAdvance(Number(e.target.value)); }}
                    data-testid="advance"
                  />
                  {prepaid && !advanceTouched ? (
                    <p className="mt-1 text-xs text-muted-foreground">The whole bill — change it if the guest paid only part online.</p>
                  ) : null}
                  {prepaidNeedsAmount && (
                    <p role="alert" className="mt-1 text-xs font-medium text-destructive" data-testid="advance-required">
                      “Already paid” needs the amount collected — otherwise no payment is recorded and the bill shows nothing.
                    </p>
                  )}
                </Labeled>
                {advancePaise > 0 ? (
                  <Labeled label="Paid by">
                    <PaymentModeSelect value={advanceMode} onChange={setAdvanceMode} required testId="advance-mode" />
                    {modeMissing && <p role="alert" className="mt-1 text-xs font-medium text-destructive">Choose how it was paid.</p>}
                  </Labeled>
                ) : null}
                {advancePaise > 0 ? (
                  <Labeled label="Paid on">
                    <Input
                      type="date" max={todayIso} value={advanceOn}
                      onChange={(e) => setAdvanceOn(e.target.value || todayIso)}
                      data-testid="advance-date"
                    />
                  </Labeled>
                ) : null}
              </div>
              <p className="text-sm" data-testid="payment-outcome">
                {balancePaise <= 0
                  ? <span className="font-medium text-emerald-700 dark:text-emerald-400">Fully paid — nothing due at check-out.</span>
                  : <span>Due at the hotel: <span className="font-semibold">{rupees(balancePaise)}</span> — collect with “Take payment”.</span>}
              </p>
            </div>
            {rateMissing && (
              <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-2 text-sm text-destructive" data-testid="rate-required">
                Set a rate per night. At ₹0 the stay bills nothing — the revenue is lost, and the occupied night still pulls ADR and RevPAR down.
              </p>
            )}
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="extraBed" className="size-4" /> Extra bed override (exceeds category occupancy)
            </label>

            <Labeled label="Notes / special requests">
              <Textarea name="notes" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="ETA, preferences, ID pending, VIP…" data-testid="booking-notes" />
            </Labeled>

            <dl className="space-y-1 rounded-md border bg-muted/40 p-3 text-sm" data-testid="bill-preview">
              <Row label={`Room (${nights} × ${rupees(toPaise(rate))})`} value={rupees(roomEnteredPaise)} />
              <Row label="Discount" value={`− ${rupees(discountPaise)}`} />
              <Row label="Extra bed" value={`+ ${rupees(toPaise(extraBed))}`} />
              <Row label={gstInclusive ? "GST (included)" : "GST"} value={gstInclusive ? `incl. ${rupees(taxPaise)}` : `+ ${rupees(taxPaise)}`} />
              <Row label="Total" value={rupees(totalPaise)} strong testid="bill-total" />
              <Row label={prepaid ? "Paid (OTA / prepaid)" : "Advance"} value={`− ${rupees(advancePaise)}`} />
              <Row label="Balance due" value={rupees(balancePaise)} strong testid="bill-balance" />
            </dl>
          </CardContent>
        </Card>
      )}

      {state.status === "error" && <p role="alert" className="text-sm text-destructive">{state.message}</p>}

      <div className="flex flex-col gap-2 sm:flex-row-reverse">
        <Button type="submit" size="lg" className="sm:min-w-40" disabled={selectedRooms.length === 0 || !guest || pending || moneyIncomplete} data-testid="confirm-booking">
          {pending ? "Confirming…" : "Confirm booking"}
        </Button>
        <Button
          type="submit"
          name="checkInNow"
          value="true"
          variant="secondary"
          size="lg"
          disabled={selectedRooms.length === 0 || !guest || pending || moneyIncomplete}
          data-testid="confirm-checkin-now"
        >
          Book &amp; check in now
        </Button>
        <Button asChild variant="outline" size="lg"><Link href="/bookings">Cancel</Link></Button>
      </div>
    </form>
  );
}

function Labeled({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="space-y-1.5"><Label>{label}</Label>{children}</div>;
}
function Row({ label, value, strong, testid }: { label: string; value: string; strong?: boolean; testid?: string }) {
  return (
    <div className={`flex justify-between ${strong ? "font-semibold" : ""}`}>
      <dt>{label}</dt><dd data-testid={testid}>{value}</dd>
    </div>
  );
}
