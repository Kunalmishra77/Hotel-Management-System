# 03 · Reservations — Tasks

Ordered, small, test-first for domain. Each ends at `rules/definition-of-done.md`. `(AC-n)/(FR-n)` = traceability. Tests use the **Test Fixtures** in `user-stories.md`.

## Schema & migration
- [x] T-1 Confirm `Reservation`/`RoomAllocation` slice + `holdExpiresAt`; write migration. (FR-1,3,16)
- [x] T-2 Add `btree_gist` + `room_no_overlap` exclusion constraint via raw SQL; reversible down. (FR-4, AC-5/6/8) The constraint covers `RoomAllocation` only; overlapping-`RoomBlock` rejection is enforced app-level in the serializable booking tx (`database-setup.md` → "No booking over a block").
- [x] T-3 Indexes: `RoomAllocation(roomId,startDate,endDate)`, `RoomBlock(roomId,startDate,endDate)` (read for availability), `Reservation(propertyId,status)`, `(propertyId,checkInDate)`, `(guestId)`. (NFR)
- [x] T-4 Seed fixtures (PROP-A, categories, rooms incl. R-103 maintenance, guests, ACME, users) for tests.

## Domain (write tests first)
- [x] T-5 `nights()` incl. tz, min-1, DST. (FR-5, AC-2)
- [x] T-6 `priceReservation()` Decimal → total/balance/breakdown = ₹13,410/₹8,410. (FR-6, AC-2)
- [x] T-7 `canTransition()` full state machine incl. illegal edges. (FR-11, AC-18)
- [x] T-8 `overlaps()` `[)` semantics (adjacent allowed). (FR-2, AC-8)
- [x] T-9 `validateOccupancy()` max + extra-bed override. (FR-17, AC-4)
- [x] T-10 `checkRateFloor()` discount threshold (`SecuritySettings.discountThresholdPaise`) / floor (`RoomCategory.floorPaise`) + `folio:discount` permission. (FR-19, AC-25)

## Application (integration tests vs test DB)
- [x] T-11 `searchAvailability()` excludes overlapping allocations/holds, **overlapping `RoomBlock`s (02-owned)**, and blocking status; test a room VACANT-but-blocked is excluded; p95 budget test on 200-room seed. (FR-2, AC-7/9/10)
- [x] T-12 `createReservation()` SERIALIZABLE txn re-checking allocations **and blocks** + folio + event + audit; a booking over an overlapping `RoomBlock` is rejected. (FR-3/4/6/7, AC-1/2/3/7)
- [x] T-13 Concurrency: two simultaneous confirms of R-201 → exactly one wins. (FR-4, AC-6)
- [x] T-14 `holdReservation()` (TTL from `Property.holdTtlHours`) + expiry job idempotent release. (FR-16, AC-14)
- [x] T-14b `confirmReservation()` promotes hold ENQUIRY→CONFIRMED, calls `ensureFolio`, emits `ReservationCreated` + audit, keeps existing allocation. (FR-23, AC-26)
- [x] T-15 Group booking all-or-nothing. (FR-15, AC-13)
- [x] T-16 `modifyReservation()` atomic re-allocation; conflict aborts cleanly. (FR-8, AC-11)
- [x] T-17 `cancelReservation()` releases allocations + event. (FR-12, AC-12)
- [x] T-18 `reallocateRoom()` atomic; folio preserved; room statuses flipped; re-check excludes allocations + blocks; `toRoomId` omitted → auto-pick same-category free room (23 FR-8). (FR-20, AC-19)
- [x] T-19 `checkIn()` transitions + room status + folio ensure + event. (FR-9, AC-15)
- [x] T-20 `checkOut()` balance gate (+`folio:defer`) + transitions + event. (FR-10, AC-16/17)
- [x] T-21 `markNoShows(propertyId, businessDate)` at night audit: NO_SHOW + release allocations (rooms → VACANT) + policy `Property.noShowRetainAdvance`. (FR-18, AC-22)
- [x] T-22 `createFromChannel()` maps source+channelRef, same availability; oversell / missing mapping → ingest unallocated with `needsAttention`, never dropped. (FR-14, AC-20/AC-27)
- [x] T-23 Corporate/agent attribution persisted + reportable. (FR-13, AC-21)
- [x] T-24 RBAC denials for USER-HK on every action. (FR-21, AC-23)
- [x] T-25 Validation: checkout≤checkin (unless `Property.dayUseEnabled`) / past date rejected, nothing persists. (FR-22, AC-24)
- [x] T-26 Error catalog codes surfaced correctly; internal detail logged not leaked.

## Queries & UI (mobile-first)
- [x] T-27 Queries: list/get/arrivals-departures/calendar, scoped + paginated.
- [x] T-28 Booking stepper (4 steps) with live bill preview + numeric keypads + 44px targets. (AC-1/2/4)
- [x] T-29 Reservation board (cards on phone, status columns on tablet) with filters.
- [x] T-30 Check-in / check-out bottom sheets; balance gate visible. (AC-15/16/17)
- [x] T-31 Optimistic status updates reconciled with server.

## E2E (Playwright, mobile viewport)
- [x] T-32 Journey: login → search → book → check-in → settle → check-out. (AC-1/9/15/17)

## Form C / FRRO register (addendum 2026-08-09)
- [x] T7 (retro-documented) Foreign-guest Form C capture at check-in: AI passport extract (proposes only) → `saveCForm` masked snapshot + PDF to encrypted storage + `CFormGenerated` + audit. (FR-24)
- [ ] T-34 `CFormSubmitted` domain event in the catalog (not broadcastable — no SSE). (FR-26)
- [ ] T-35 `markCFormSubmitted(cformId, submissionRef)` — `checkin:perform`, `GENERATED→SUBMITTED` + ref, event + audit, idempotent, never touches the PDF. (FR-26, AC-29/30)
- [ ] T-36 Queries `listCForms()` (scoped, cursor-paginated, masked — nationality only) + `getCFormBytes()` (authorized PDF re-download, non-public like payslips). (FR-25, AC-28)
- [ ] T-37 Form C register UI at `/bookings/form-c` (cards on phone) + record-submission dialog + PDF download route + nav item (`reservation:view`). (FR-25/26)
- [ ] T-38 Integration tests: submission lifecycle + idempotency, RBAC (HK denied, ACC view-only), register scoping + no-PII-in-payload. (AC-28/29/30)

## Addendum 2026-10-29 — split stay (FR-27/28/29)
- [x] T-39 Pure `domain/split-stay.ts` (night keys, picks→segments, suggest, validate) + unit tests.
- [x] T-40 `availabilityGrid` + `searchAvailabilityGrid` action; `createBooking` accepts `segments`; check-in arrival-room only; night-audit room switch; reallocate never claims an earlier segment's nights.
- [x] T-41 Booking form: partly-free rooms + split-stay night picker; booking page shows the room plan.
- [x] T-42 Integration tests `tests/integration/split-stay.test.ts` (grid, segments, overlap refused, gap refused, arrival-room check-in, cancel guard).

- [x] **T-63** (client, 27 Dec 2026 — FR-RB-2) Room board: a checked-in guest owns the room; previous guest not checked out → warning, not "Due out". `rooms/domain/live-status.ts roomDay.notCheckedOut`, `rooms/queries.ts`, `room-chip.tsx`, `room-action-sheet.tsx`. Test: unit `live-status.test.ts`.
## Done
- [x] T-33 `/review-module` clean; every AC mapped to a green test; DoD satisfied.

## Addendum 2026-11-24 — OTA voucher paste (FR-OV-1..3)
- [x] T-43 Pure `domain/ota-voucher.ts` (Go-MMT voucher; stacked + two-column text) + unit tests `tests/unit/reservations/ota-voucher.test.ts`.
- [x] T-44 `channelRef` on `bookingFields`, persisted; duplicate guard in `createBooking`; integration test `tests/integration/ota-voucher-booking.test.ts`.
- [x] T-45 `OtaVoucherPaste` card on the booking form (fills source/dates/guests/rate/prepaid/notes, runs availability).
- [x] T-64 (FR-OV-4..6, client 29 Dec 2026) Voucher PDF upload: ADR 0010 `unpdf`; `voucher-pdf.ts` (file guards + text), parser reads deductions + Customer GST Details (unit `ota-voucher-pdf.test.ts`, `voucher-pdf.test.ts`); `OtaVoucherRecord` + migration `20261230090000_ota_voucher_record`; `voucher-core.ts attachVoucherCore` (channel/id guards, storage, event `OtaVoucherAttached`, audit); `readOtaVoucherPdf` / `attachOtaVoucher`; New booking upload (saved on Confirm); folio `OtaVoucherCard` + `/api/ota-vouchers/[id]`; OTA bill pre-filled to the voucher company.
- [ ] T-46 Booking.com / Agoda / Expedia / Airbnb formats — from real sample emails.
- [x] **T-47** (client, 26 Nov 2026 — "₹2,000 advance liya, show kyu nahi") Booking page shows the advance taken before check-in (amount, mode, stay total, to collect at check-in) — `reservations/pre-arrival-advance.ts`; check-in does not post the advance again when the same amount was already entered by hand with Take payment (`lifecycle-actions` T4 guard; test `payment-modes` "not posted twice").
- [x] **T-48** (client, 7 Dec 2026 — Satyam Sahay BK-QBJJQOH1, D-1/3 → D-1/17 on arrival day) Transfer to another property is allowed ON the check-in day: zero nights stayed at the origin, so the SAME booking moves (same code, folio, advance; room nights reversed + re-posted at the destination; origin room → housekeeping) — one bill, no second booking (`reservations/same-day-transfer.ts`). Rate is optional (blank = current rate) with a GST-included / on-top choice; the card defaults to today + the booked check-out. A transfer later in the stay still splits per property (each property has its own GSTIN). Test `tests/integration/transfer-property.test.ts`.
- [x] **T-49** (client, 7 Dec 2026 — "swap room me kewal D1/3 ka option deta hai"; Satyam D-1/3 ↔ Neil Kevin D-1/17) Swap room: on the in-house guest's check-in day the swap list shows bookings at ANY property and the swap moves both bookings + folios (and satellite rows) to each other's property; after the check-in day it stays same-property (use Transfer). Tests: unit `swap` + integration `transfer-property` (cross-property swap).

- [x] **T-50** (client, 9 Dec 2026 — "same rate pe transfer karna chahiye, MMT walo ka") *Check in at a different property* keeps the booked rate: the rate box is blank by default ("same as now ₹X incl. GST"); picking a room no longer pre-fills the room's base rate. A typed rate is read as GST-inclusive or on top (radio), like Transfer. Same rule as Extend. Test: `transfer-property.test.ts` "relocate … keeps the booked rate".
- [x] **T-51** (client, 9 Dec 2026 — "the staying guest agreed to shift, let us move them") Swap room now accepts an **in-house** other guest, **same property only**: both guests move from today, nights already stayed stay on the old rooms, rates and bills unchanged, both rooms stay OCCUPIED. An in-house guest at another property is refused (bill would split — Transfer). Candidates list shows them as "staying now (moves from today)". Tests: unit `swap.test.ts`, integration `transfer-property.test.ts` (in-house ↔ in-house), `swap-rooms.test.ts`.
- [x] **T-52** (client, 10 Dec 2026 — FR-RR-1 "returning guest = last rate") New booking: once a guest who stayed before is picked, the rate per night defaults to their **last stay's rate** (in-house/checked-out, rate > 0; this property first, else any property the user sees) instead of the room's base rate — shown as GST-inclusive when that re-bills exactly (e.g. ₹2,500 incl.), else pre-tax + GST on top. Single-room bookings only (a group keeps the rooms' sum); a typed rate or a pasted OTA voucher always wins; a hint names the stay it came from. `reservations/last-stay-rate.ts`, `domain/pricing.ts rateEntryFor`. Test: unit `pricing.test.ts`.
- [x] **T-53** (client, 10 Dec 2026 — FR-AD-1 advance date) Booking form "Paid on" date beside "Paid by" (default today, max today); `Reservation.advanceReceivedOn` (`@db.Date`, migration `20261210090000_advance_received_on`); booking core rejects a future date; check-in stamps the `ADVANCE:` payment `receivedAt` via `domain/advance-date.ts advanceReceivedAt`; booking page shows "on <date>". Test: unit `advance-date.test.ts`.
- [x] **T-54** (client, 11 Dec 2026 — FR-AR-1) Same-day check-out frees tonight: `checkOut` ends the stay's allocation at today when `leavesOnArrivalDay` (`domain/allocations.ts`). Root case: D-1/17 2F-2 (BK-H4BM2PPC) and 2F-3 (BK-IWP09LNB) checked in and out on 11 Dec; the board showed them Vacant but the booking search offered only 3F-1. Test: unit `allocations.test.ts`.
- [x] **T-55** (client, 11 Dec 2026) Room board: an occupied room whose guest checks out today is drawn dark yellow and labelled "Check-out today" (legend entry added). `rooms/components/room-chip.tsx`.
- [x] **T-56** (client, 11 Dec 2026) Booking page header shows the booking source (Direct / Booking.com / MMT …) as a badge beside the status, next to the guest name and id. `app/(dashboard)/bookings/[id]/page.tsx`.
- [x] **T-57** (client, 13 Dec 2026 — FR-UC-1) "Undo check-out" on the booking page (inline confirm), `reservations/undo-checkout-action.ts`, `domain/transitions.ts canUndoCheckOut` (24 h window). Test: unit `undo-checkout.test.ts`.
- [x] **T-58** (client, 13 Dec 2026) Room board colours: due out today = light yellow, checked out / housekeeping = dark yellow, clean vacant = dark green, occupied = dark red; reserved moved to blue so it is not confused with dark yellow. `styles/globals.css` status tokens, `rooms/components/room-chip.tsx`, `docs/architecture/ui-foundation.md`.
- [x] **T-59** (client, 20 Dec 2026 — FR-EX-2) Extend into another room: `extendStaySchema.toRoomId`, `move-actions.ts extendStay`, `extension-blockers.ts` (who holds the room), `extension-actions.ts getExtensionOptions`, `components/extend-stay-card.tsx` (blockers + free-room picker). Test: unit `extension-blockers.test.ts`.
- [x] **T-60** (client, 20 Dec 2026 — FR-BF-1) Bookings list Room + Room type filters: `domain/finder.ts roomKey/matchRoomIds`, `finder-queries.ts`, `components/bookings-finder.tsx`. Test: unit `finder-room-filter.test.ts`.
- [x] **T-61** (client, 21 Dec 2026 — FR-RT-1) Channel-scoped rate change: `domain/stay-channels.ts`, `setRoomRateSchema.channel`, `move-actions.ts setRoomRate`, `billing correctRoomRate.onlyNights`, `components/rate-channel-picker.tsx` on Edit room rate + Fix room rate. Test: unit `stay-channels.test.ts`.
- [x] **T-62** (client, 23 Dec 2026 — FR-26a) Form C: OCI card / visa-not-required hides the visa date fields. `components/check-in-cform-step.tsx`.

## Addendum 2026-12-31 — attention flag resolves
- [x] T-NA-1: clear `needsAttention` on check-in (`lifecycle-actions`) and on room assign / move / modify (`move-actions`); one-off cleanup of the stale flag on BK-AKV7L13E (FR-14).

## Addendum 2027-01-02 — one check-out date, both ways
- [x] T-SH-2: `domain/checkout-change.ts` (`checkOutChange`, `earliestCheckOut`); `components/extend-stay-card.tsx` calls `shortenStay` for an earlier date (min = today), hides rate/channel/payment then; `shorten-stay-card.tsx` removed from the booking page (FR-SH-2). Test: unit `checkout-change.test.ts`.
