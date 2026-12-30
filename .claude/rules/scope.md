# Scope

Source of truth: the client's *PMS Requirement Document* (§1–§19). Decision: **all 19 sections are in scope and built now** — nothing deferred to a "phase 2". §19 "Future Expansion" items are full modules in this build.

## The 28 modules (each is a `specs/NN-*/` bundle)

*(Modules 00–25 map to client §1–19; module 26 is the go-live data-onboarding tool derived from the Objective's "complete guest database"; module 27 is the owner portal — a MoM-2026-08-03 binding addition for property owners.)*

| # | Module | Scope § | Notes |
|---|---|---|---|
| 00 | platform | 15,16,18 | Auth, tenancy, app shell, audit, backup, events — foundation |
| 01 | property-management | 1 | Properties, GST/owner, floors, real-time occupancy |
| 02 | room-inventory | 1 | Room categories, rooms, status (vacant/occupied/reserved/maintenance/housekeeping) |
| 03 | reservations | 2 | Booking, sources, nights, rate/discount/tax/advance/balance, auto-bill |
| 04 | guest-crm | 3 | Profile, contact, IDs+scans, additional info, search |
| 05 | guest-history | 4 | Visits, room-nights, revenue, preferences, bills, outstanding |
| 06 | billing-payments | 5 | **Folio + GST invoice + night audit**, payment modes, split |
| 07 | expense-management | 6 | Heads/categories, daily/monthly/property-wise |
| 08 | profit-reports | 7 | Income vs expense, per-property profit |
| 09 | staff-management | 8 | Records, attendance, salary calculation |
| 10 | housekeeping | 9 | Mobile room-status updates, linen, complaints |
| 11 | maintenance | 10 | Job records + preventive-maintenance reminders |
| 12 | communications | 11 | WhatsApp / Email / SMS automations + templates. **Addendum 2026-12-30:** two-way WhatsApp inbox + auto-reply + Meta template sending (FR-26..32); mass email via Amazon SES with daily cap, unsubscribe link, bounce/complaint handling and campaign report (FR-33..37). |
| 13 | booking-channel-integrations | 12 | OTA / channel manager connectors |
| 14 | dashboard-analytics | 13 | Live dashboard, occupancy, ARR, RevPAR, trends |
| 15 | search-export | 14 | Fast multi-field search; Excel/PDF/CSV export |
| 16 | access-control-security | 15,18 | RBAC, 2FA, encryption, audit trail, backup |
| 17 | mobile-experience | 16 | PWA, offline, responsive, cross-device sync |
| 18 | ai-features | 17 | Chatbot, NL search, sentiment, forecast, rate suggest, segmentation |
| 19 | pos | 19 | Restaurant / point of sale → posts to folio. **Addendum 2026-08-08:** now also guest **in-room QR self-ordering** (per-room QR → staff-accept gate → existing settle-to-folio; no guest payment) + a software **kitchen ticket lifecycle** with live display. Still out: KDS hardware, thermal printers, table management, dynamic pricing. See `specs/19-pos` FR-19–FR-26. |
| 20 | inventory-stock | 19 | Store/stock inventory (distinct from room inventory). **Addendum 2026-08-09 (MoM):** 6 domains (General/Housekeeping/Laundry/Kitchen/Maintenance/Store) + laundry linen reconciliation (sent vs returned + tolerance). See `specs/20-inventory-stock` FR-7–10. |
| 21 | payroll | 19 | Salary runs from staff + attendance |
| 22 | accounting-sync | 19 | Tally / Zoho Books export/sync |
| 23 | booking-engine | 19 | Public direct online booking website |
| 24 | dynamic-pricing | 19 | Occupancy/season-based rate automation |
| 25 | corporate-crm | 19 | Corporate/travel-agent sales relationships |
| 26 | data-onboarding | Objective | Go-live import of existing guests / bookings / opening balances (CSV/Excel), validate → commit → rollback |
| 27 | owner-portal | MoM 2026-08-03 | Property-owner login (read-mostly): financials, document vault (two-way), schedule tracker (compliance dates + maintenance + occupancy), owner payout statement + disbursement ledger (management-fee model) |

## Out of scope (explicit)
- Native iOS/Android apps — the **PWA** covers all devices (§16). Native shells can wrap the PWA later without re-architecture.
- Building our own OTA/payment/messaging networks — we integrate; we do not replace them.
- Going *live* on WhatsApp/SMS/OTA/payments without the client completing external onboarding (KYC, DLT, BSP, OTA certification). We build + sandbox-verify; the client activates. See `integrations.md`.

## Scope-change rule
Any new requirement updates the relevant `specs/NN-*/requirements.md` **and** this file before code changes. Scope drift without a spec update is prohibited.
