# 03 · Reservations — Requirements

> Exemplar spec (depth bar for all modules). Source: client doc §2. Read with `.claude/rules/business-rules.md` (availability, folio), `rules/reporting.md`, `rules/non-functional-requirements.md`, `prisma/schema.prisma`.

## Purpose & scope
Record, price, and manage bookings from all sources; guarantee no overbooking; create the folio that billing (06) settles. Owns the reservation lifecycle and room allocation (the availability truth).

**In scope:** enquiry→confirmed→in-house→checked-out (+cancel/no-show), tentative holds, single & group (multi-room) bookings, room allocation, rate/discount/extra-bed/tax/other/advance capture, auto bill preview, availability search, all booking sources (incl. OTA records created by 13), source/corporate/agent attribution.
**Out of scope:** folio ledger math & GST invoice (06), OTA sync mechanics (13), public web booking (23), dynamic rate computation (24 — this module consumes a resolved rate).

## Dependencies
- **Tier 0:** 00-platform (auth, tenancy, events, audit), 01-property-management, 02-room-inventory.
- **Tier 1 peer:** 04-guest-crm.
- **Downstream consumers:** 06-billing, 14-analytics, 12-communications, 13-channels.

## Data owned
`Reservation`, `RoomAllocation` (+ derived hold expiry). Reads: `Room`, `RoomCategory`, `RoomBlock` (owned by 02 — availability exclusion), `Guest`, `RatePlan`/`DynamicRate`, `Corporate`, `TravelAgent`. On confirm, calls `billing.ensureFolio()` to create the `Folio` (owned by 06). Config it reads from `Property` (`dayUseEnabled`, `holdTtlHours`, `noShowRetainAdvance`) and `SecuritySettings` (`discountThresholdPaise`).

## Functional requirements (EARS)
- **FR-1 (ubiquitous):** Represent every booking as a `Reservation` scoped to one property with a unique human `code`.
- **FR-2 (event):** When availability is requested for a date range, category, and occupancy, return only rooms with no overlapping `RoomAllocation`/hold, **no overlapping `RoomBlock`** (owned by 02, written via `11.blockRoom`), and no blocking room status, for that range. Availability = allocations + blocks (`docs/architecture/database-setup.md`), not room status alone.
- **FR-3 (event):** When a reservation is confirmed, create exactly one `RoomAllocation` per room-range, persisted in the same transaction that (re-)checks availability — that check must exclude both overlapping `RoomAllocation`s and overlapping `RoomBlock`s.
- **FR-4 (unwanted):** If a confirm/allocate would overlap an existing allocation **or an existing `RoomBlock`** for the same room, reject it atomically — overbooking (and booking over a maintenance block) must be impossible. The DB exclusion constraint covers allocations; the serializable booking tx additionally checks `RoomBlock` (`database-setup.md` → "No booking over a block").
- **FR-5 (ubiquitous):** Record source, adults, children, check-in/out dates; compute `nights` in property-local days (min 1). Client §2's "Check-in Date & Time" is captured as the booked `checkInDate` (`@db.Date`) **plus the optional `expectedArrival`** (planned check-in time / ETA at booking, e.g. "18:00", "late evening"); the actual `checkInAt`/`checkOutAt` timestamps are stamped at check-in/out.
- **FR-6 (ubiquitous):** Capture `ratePaise, discountPaise, extraBedPaise, taxPaise, otherChargesPaise, advancePaise`; present bill preview `total = rate×nights − discount + extraBed + otherCharges + tax`, `balance = total − advance`.
- **FR-7 (event):** When confirmed, emit `ReservationCreated`, write audit, and (direct source) trigger confirmation via 12.
- **FR-8 (state):** While `CONFIRMED`, allow modify/cancel, each re-validating availability and re-emitting the right event.
- **FR-9 (event):** When check-in is performed, set `IN_HOUSE`, stamp `checkInAt`, set room(s) `OCCUPIED`, ensure a `Folio`, emit `GuestCheckedIn`.
- **FR-10 (event):** When check-out is performed, require folio balance settled or explicitly deferred (permission `folio:defer`), set `CHECKED_OUT`, stamp `checkOutAt`, set room(s) `HOUSEKEEPING`, emit `GuestCheckedOut`.
- **FR-11 (unwanted):** If an illegal status transition is requested, reject it (state machine in design).
- **FR-12 (state):** While `CANCELLED`/`NO_SHOW`, release allocations so inventory is bookable again.
- **FR-13 (ubiquitous):** Support corporate/travel-agent attribution for revenue segmentation (§7, module 25).
- **FR-14 (event):** When 13 pushes an OTA reservation (`createFromChannel`), create a `Reservation` with mapped source + `channelRef`, consuming the same availability as direct. If no room is free (oversell) or the room-type mapping is missing, still **ingest** the reservation unallocated and flag it `needsAttention: 'OVERSELL' | 'MAPPING_MISSING'` for reception to resolve — never drop a paid OTA booking.
- **FR-15 (event):** When a group (multi-room) booking is confirmed, allocate all rooms atomically — all succeed or none (no partial group).
- **FR-16 (state):** While a reservation is a tentative `ENQUIRY` hold, reserve inventory for the property's configured TTL `Property.holdTtlHours` (default 24h); on expiry the hold is auto-released by a scheduled job.
- **FR-17 (unwanted):** If occupancy (adults+children) exceeds the room category's `maxAdults/maxChildren`, reject unless an extra-bed override is applied.
- **FR-18 (event):** When night audit runs (14) via `markNoShows(propertyId, businessDate)`, mark `CONFIRMED` reservations whose check-in date has passed without check-in as `NO_SHOW`, release their allocations (rooms → VACANT), and apply the no-show policy `Property.noShowRetainAdvance` (retain vs release advance).
- **FR-19 (unwanted):** If a rate below the category floor or a discount above the threshold `SecuritySettings.discountThresholdPaise` is entered, require permission `folio:discount` and write an audited override; otherwise reject.
- **FR-20 (state):** While `IN_HOUSE` (or, for 23, when reassigning an equivalent room), allow `reallocateRoom(reservationId, toRoomId?)` — re-allocate to a different room atomically, preserving the folio; when `toRoomId` is omitted, auto-pick a free room in the same category (23 FR-8).
- **FR-21 (ubiquitous):** Every reservation mutation is property-scoped, authorized server-side, audited, and emits its domain event (`business-rules.md` §20).
- **FR-22 (unwanted):** If check-out date ≤ check-in date when `Property.dayUseEnabled` is false, or dates are in the past for a new booking, reject at validation; nothing persists. When `Property.dayUseEnabled` is true, `checkIn == checkOut` is allowed (nights = 1).
- **FR-23 (event):** When a tentative `ENQUIRY` hold is confirmed via `confirmReservation(reservationId)`, promote it `ENQUIRY→CONFIRMED`, ensure a `Folio` (`billing.ensureFolio`), emit `ReservationCreated`/audit, and keep the existing allocation (no re-allocation) — the hold's reserved inventory carries straight into the confirmed booking.

## Form C / FRRO — foreign-guest arrival reporting (addendum 2026-08-09)
India requires every hotel to report a foreign national's arrival to the FRRO/FRO (Form C). Binding client rule (MoM 2026-08-03): **the C-Form is captured when a foreign guest's passport is on file** (i.e. a PASSPORT/VISA id is uploaded), and staff must be able to **track which C-Forms have been reported to the FRRO**.

- **FR-24 (capture — already built, T7):** When a reservation's guest has a PASSPORT or VISA id on file, the check-in flow requires a Form C step. `saveCForm` extracts passport fields via the AI layer (proposes only; reception verifies), persists a **masked** snapshot (full passport/visa numbers stay encrypted on `GuestId`, never on `CForm`), renders the Form C PDF to **encrypted object storage** (DB keeps only `pdfObjectKey`), and emits `CFormGenerated` + audit. The C-Form starts `status = GENERATED`.
- **FR-25 (register):** Provide a property-scoped **Form C register** listing every foreign-guest C-Form — guest name, nationality, arrival/departure, status, and submission reference — with cursor pagination. Read requires `reservation:view`; it exposes **no** passport/visa numbers (only nationality). The generated PDF is re-downloadable from the register through the same authorized, non-public path as payslips (`getCFormBytes`).
- **FR-26 (submission tracking):** `markCFormSubmitted(cformId, submissionRef)` records that a C-Form was submitted on the e-FRRO portal: `GENERATED → SUBMITTED`, stores the portal `submissionRef`, emits `CFormSubmitted` + audit. Requires `checkin:perform`. Idempotent — re-recording with the same ref is a no-op; the action never regenerates or mutates the PDF. **Honest live blocker (`integrations.md`):** we do not auto-submit to the Bureau of Immigration e-FRRO portal (that needs certified access); staff submit on the portal and record the reference here. An e-FRRO submit adapter can be added later behind an interface without touching call sites.
- **FR-26a** (client, 23 Dec 2026) Visa type "OCI Card holder" (lifelong) or "Not required (Nepal / Bhutan)": the Form C step hides the visa issue / expiry dates, does not require them, and sends none.

### Addendum 2026-10-29 — partial availability + split stay (client audit #5, decisions D3/D4)
- **FR-27 (partial availability):** After "Check availability", the booking form shows, besides rooms free for every night, every room free for **part** of the range with its free windows (night-by-night grid). Same truth as booking: allocations + blocks + an under-maintenance room is unsellable.
- **FR-28 (split stay):** One booking may place the guest in different rooms on different nights. Reception picks a room per night (or "Suggest fewest room changes"); the plan is submitted as allocation **segments** that must tile `[checkIn, checkOut)` exactly. Each segment is re-checked in the SERIALIZABLE booking tx; `room_no_overlap` remains the backstop. One bill, **one nightly rate** (D4-a). Check-in occupies only the arrival room; the night audit flips the leaving room to HOUSEKEEPING and the next room to OCCUPIED on the switch morning.
- **FR-29 (board-status guard):** Creating a booking flips its first room to RESERVED only when the stay starts today (and only a VACANT room); cancelling returns to VACANT only rooms the booking held as RESERVED.

## Non-functional (cited)
Availability search p95 < 500ms; create/confirm p95 < 800ms; no overbooking under concurrency; booking completable in a few taps on a phone. (`rules/non-functional-requirements.md`)

## Business rules referenced
`business-rules.md` §1–4 (availability/nights), §5 (folio per in-house reservation), §18–19 (transitions), §20 (validate→authorize→transaction→event→audit).

## Addendum 2026-11-05 — guest details collected at check-in (client)
- **FR-CI-1** A booking needs only the guest's name, mobile and address. The check-in wizard has a **Details** step that collects the rest.
- **FR-CI-2** Check-in is refused server-side (`completeCheckIn`) until the guest record holds: mobile, WhatsApp ("same as mobile" by default), gender, nationality, home address (street, city, country) and at least one photo ID. The refusal names what is missing.
- **FR-CI-3** Email and date of birth are optional at check-in. When skipped, they show as optional items on the booking's Pending information card. Older guests missing WhatsApp, gender or nationality show those as required items there.
- **FR-CI-4** The go-live importer (module 26) calls `checkIn` directly. Imported history keeps whatever the source file had.

## Addendum — guaranteed late arrival (client, 12 Nov 2026)
- **FR-LA-1** A CONFIRMED booking whose check-in day has come — or one already marked NO_SHOW — can be **held for a late arrival** (`Reservation.arrivalGuaranteed`): the guest called to say they're still coming and will pay from the booked check-in date. Holding a NO_SHOW returns it to CONFIRMED (a room is then assigned with Move / assign room, since the no-show released it).
- **FR-LA-2** The night audit never marks a held booking NO_SHOW and never releases its room; it appears in today's arrivals every day until the guest comes.
- **FR-LA-3** At check-in every night from the booked check-in date is billed (the normal full-stay check-in). Removing the hold returns the booking to the normal no-show rule. Every change is audited (`reservation:late-arrival`).

## Addendum — OTA bookings from a pasted voucher (client, 24 Nov 2026)
Step 1 of bringing online bookings in without a per-OTA certification (step 2 = booking emails read from a forwarding mailbox into 13's inbox; step 3 = a channel manager behind 13's `ChannelManager` interface).
- **FR-OV-1** On New booking, reception pastes an OTA voucher or booking email; a pure parser (`domain/ota-voucher.ts`) fills channel, OTA booking id (`Reservation.channelRef`), guest name (search + new-guest name), dates (check-out and nights from the voucher), adults/children, rate per night before GST (room charges ÷ nights, GST added on top), and "Already paid — Online" when the voucher says Paid Online. Staff still pick the room and confirm; nothing is saved before Confirm.
- **FR-OV-2** Formats read: Go-MMT host voucher (MakeMyTrip, Goibibo). Anything else is refused with a plain message — never a guess. Booking.com / Agoda / Expedia / Airbnb are added from real sample emails.
- **FR-OV-3** One OTA booking id is booked once per property: `createBooking` refuses a second live booking with the same `channelRef` and names the existing booking code.

## Addendum — returning guest's rate (client, 10 Dec 2026)
- **FR-RR-1** When staff pick a guest who has stayed before (in-house or checked out, non-zero rate), the new booking's rate per night shall default to that guest's **last stay rate** — at the same property if they stayed there, else their latest stay anywhere the user can see — instead of the room's base rate. It is only a default: staff can type any rate, and a pasted OTA voucher's rate wins. Group / multi-room bookings keep the sum of the rooms' rates.
- **FR-AD-1** (client, 10 Dec 2026) When an advance is taken at booking, staff shall pick the day the guest paid it ("Paid on", default today, never in the future). Check-in posts the advance folio payment dated to that day (mid-day property-local, never later than now), so the bill and payment reports show it on the day it was actually paid; the booking page shows the date before check-in. Old bookings / OTA ingest (no date) keep the check-in time.
- **FR-AR-1** (client, 11 Dec 2026) A guest who checks out on the day they checked in is still billed the minimum one night, but the room is empty that night: check-out shall end the allocation at today (an empty range on the arrival day), so the room is offered again for that night's bookings. The allocation row is kept as the record of the room used.
- **FR-UC-1** (client, 13 Dec 2026) A check-out done by mistake while the guest is still staying can be undone within 24 hours by a user with `checkout:perform`: the same booking and folio return to In-house, the last room is held again to the booked check-out and marked Occupied (refused if that room was sold for the night), and the change is audited and emits `ReservationModified`. Extra nights go through "Extend stay"; a bill issued at check-out is corrected with "Correct bill". Not a lifecycle edge — CHECKED_OUT stays terminal otherwise.
- **FR-RB-2** (client, 27 Dec 2026) On the room board a room belongs to the guest checked in for tonight. If the previous guest's stay ended today but they were never checked out, the room is not shown as "Due out" against the new guest; it shows the new guest ("till <date>") plus a warning "<previous guest> not checked out", and the room sheet links to that booking so reception can check them out.
- **FR-EX-2** (client, 20 Dec 2026) When the current room is booked by someone else for the nights an extension adds, Extend stay shall (a) say which booking(s) hold it — code, guest, dates, with a link — or which maintenance block, and (b) offer the rooms free for the added nights; picking one gives the added nights in that room as their own segment (the guest keeps the current room until the old check-out). Single-room bookings only. If the change-over is today or earlier for an in-house guest, the old room goes to Housekeeping and the new one to Occupied. The Move action's "no nights left" refusal points to Extend stay. Availability is re-checked in the same serializable transaction.
- **FR-BF-1** (client, 20 Dec 2026) The Bookings list shall filter by **room** (typed or picked; "3f3", "3F 3" and "3F-3" all match, an exact room never also matches a longer number) and by **room type** (category name, e.g. Attached / Outside bath), combined with the property, status and date filters. A booking matches if any of its rooms matches. Filters live in the URL (`room`, `rtype`).
- **FR-RT-1** (client, 21 Dec 2026) When a stay's nights were sold through more than one channel (e.g. one night prepaid on MakeMyTrip, then extended Direct), Edit room rate / Fix room rate shall ask which channel's nights the new rate is for, or explicitly all nights; the server refuses a whole-stay change without that choice (a chosen night window also counts). Only those nights are reversed and re-posted, so a prepaid OTA night keeps the price the OTA collected. The booking's going-forward rate changes only when the re-priced nights include the stay's last night.
