# ADR 0010 — `unpdf` to read OTA voucher PDFs

**Date:** 2026-12-30 · **Status:** accepted · **Spec:** 03 FR-OV-4..6

## Context
The client asked (29 Dec 2026) that reception upload the MakeMyTrip / Goibibo
voucher PDF instead of copy-pasting its text, and that the stay keep the voucher's
own figures (commission, GST on commission, TCS, TDS, payable) and, for MyBiz
bookings, the company the GST bill is raised to. The app had no way to read PDF
text (`@react-pdf/renderer` only writes PDFs).

## Decision
Add **`unpdf` 3.1.1** (MIT, UnJS). It ships Mozilla's pdf.js as a serverless
build with no worker setup, so the voucher is read on the server inside a Server
Action. Only `extractText` is used — no rendering, no scripts. The text goes to the
existing pure parser `reservations/domain/ota-voucher.ts`.

Guards on the untrusted file: `%PDF-` magic bytes, 5 MB cap, 10-page cap, and a
plain refusal when the text isn't a known voucher layout (never a guess).
`serverExternalPackages: ["unpdf"]` keeps it out of the server bundle.

## Alternatives
- `pdfjs-dist` directly — same engine, but needs worker / legacy-build wiring in Node and Next.
- Client-side extraction in the browser — ships ~1 MB of pdf.js to every phone; rejected (mobile-first budget).
- Keep paste-only — the client explicitly asked for upload.

## Consequences
One dependency, about 2.5 MB unpacked, used only by the voucher path and loaded lazily (`await import("unpdf")`).
Scanned (image-only) vouchers have no text and are refused with a "paste the text instead" message — OCR is out of scope.
