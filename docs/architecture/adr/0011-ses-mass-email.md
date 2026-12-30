# ADR 0011 — Amazon SES for marketing email (SMTP interface, no new dependency)

**Status:** Accepted (2026-12-30)

## Context
The client wants mass email to past guests (about 2,000 a day) — brief of 29 Dec 2026, point 7.
Gmail SMTP (ADR 0009) is fine for bills and confirmations but has a low daily limit and would
hurt the mailbox's reputation if used for bulk sends. `tech-stack.md` already lists SES as an
email option. Bulk senders must also offer one-click unsubscribe and handle bounces/complaints.

## Decision
- Send marketing email through **Amazon SES's SMTP interface** (`email-smtp.ap-south-1.amazonaws.com`,
  India region per `compliance.md`) with the existing **nodemailer** (ADR 0009) — no AWS SDK.
- One more adapter behind `MessagingProvider` (`src/lib/messaging/ses.ts`), selected by an EMAIL
  `MessagingAccount` with `provider="ses"`, `mode="live"`. Dispatch routes only `MARKETING` email
  to it; transactional email stays on SMTP.
- Bounces/complaints arrive as **Amazon SNS** HTTPS notifications. The signature is verified
  with Node's `crypto` against the signing certificate, fetched only from
  `https://sns.<region>.amazonaws.com/`. No SDK.
- Secrets env-only: `SES_SMTP_USER`, `SES_SMTP_PASS`, `SES_FROM`, optional `SES_SMTP_HOST`,
  `SES_CONFIGURATION_SET`, `SES_DAILY_LIMIT`.

## Consequences
- Going live = client verifies `woodpecker4me.com` in SES (DKIM/SPF/DMARC DNS records), requests
  production access (leaves the SES sandbox), creates SMTP credentials and an SNS topic → our
  webhook; then we set env + flip the account row. No code change.
- Live blocker stated honestly: until SES production access is granted, SES only delivers to
  verified addresses.
