# 12 · Communications — Tasks

Test-first for render/consent/schedule logic. Sending always off the write path. Each ends at `rules/definition-of-done.md`. `(AC-n)/(FR-n)`.

## Schema & migration
- [x] T-1 Confirm `MessageAutomation`, `Campaign`, `CommunicationConsent`, `MessagingAccount` + `MessageLog` fields (**confirmed present in canonical schema**; migration materializes the slice); indexes `MessageLog @@index([propertyId, createdAt])` (property-scoped paginated history), `@@index([guestId])`, `@@index([status])`. (FR-1/2/23)
- [x] T-2 Seed fixtures (templates, automations, consents, guests, sandbox account).

## Domain (write tests first)
- [x] T-3 `renderTemplate` incl. `RENDER_MISSING_VAR`. (FR-18, AC-16)
- [x] T-4 `selectChannelAndLanguage` preference + `en` fallback. (FR-8)
- [x] T-5 `isMarketingAllowed` consent + purpose-limitation. (FR-10, AC-8)
- [x] T-6 `nextAllowedSendTime` quiet hours. (FR-21, AC-10)
- [x] T-7 `dueScheduledSends` idempotent per reservation/automation. (FR-13, AC-11)

## Application / workers (integration tests)
- [x] T-8 Event consumer → render → enqueue outbox (not inline). (FR-3, AC-1)
- [x] T-9 `messagingWorker` sandbox path (no call, deterministic status). (FR-4, AC-2)
- [x] T-10 Live dispatch via provider; approved-template gate. (FR-5/9, AC-3/4)
- [x] T-11 Delivery webhook: signature + inbox dedupe + status advance. (FR-6/22, AC-5/6)
- [x] T-12 Retry/backoff → dead-letter + admin alert; front desk unblocked. (FR-7, AC-7)
- [x] T-13 Opt-out inbound → consent + suppression. (FR-11, AC-9)
- [x] T-14 Campaign fan-out one/eligible recipient + approval. (FR-14, AC-12)
- [x] T-15 Inactive automation/template → no send. (FR-17, AC-13)
- [x] T-16 Feedback capture → `FeedbackReceived`; expose `recordSentiment(feedbackId, label, score)` as the action 18 calls to write the sentiment label back (18 never writes `Feedback` directly). (FR-16, AC-14)
- [x] T-17 `PaymentDueDetected` → reminder enqueued, **idempotent per `(folioId, businessDate)`** (06 and 14 both emit it → at most one reminder per folio/day). (FR-20, AC-15)
- [x] T-18 RBAC: template/campaign management denied without perm. (FR-19, AC-17)
- [x] T-19 PII minimization in logs/provider payloads. (FR-15, AC-18)

## Provider adapters
- [x] T-20 `MessagingProvider` interface + MockProvider (default) + contract tests.
- [x] T-21 WhatsApp/SMS/Email adapters (live gated); document BSP/DLT/DKIM blockers.

## UI (mobile-first)
- [x] T-22 Templates + automations + campaign builder (consent preview). (AC-12)
- [x] T-23 Message log with status filters.

## Addendum 2026-12-30 — WhatsApp inbox + auto-reply (FR-26..31)
- [x] T-26 Schema: `WhatsAppConversation`, `WhatsAppMessage`, `WhatsAppSettings` + migration.
- [x] T-27 Pure domain: `meta-webhook.ts` (parse Meta payload), `auto-reply.ts` (office hours, cooldown, STOP/START, 24-h window) + unit tests.
- [x] T-28 `lib/messaging/meta-cloud.ts` adapter (session send, signature verify) + webhook GET verify / POST Meta branch.
- [x] T-29 Inbox core: ingest inbound (guest match, dedupe, encrypt, unread), auto-reply + STOP via the outbox; dispatch session path updates the message status.
- [x] T-31 Pure `domain/wa-template.ts` (Meta text, param cleaning, name:lang parse) + tests; params captured at enqueue; Meta adapter `sendTemplate`; dispatch passes params + language; template-link card on Communications → Templates. (FR-32)
- [x] T-30 Actions + queries: reply, mark read, settings, simulate (sandbox); inbox page + settings card.

## Addendum 2026-12-30 — Mass email via Amazon SES (FR-33..37)
- [x] T-32 Schema: `Campaign` name/subject/propertyId/counts, `MessageLog.campaignId` + index; migration. ADR 0011 (SES over SMTP, SNS verify with node crypto — no new dependency).
- [x] T-33 Pure domain: `send-plan.ts` (daily-cap day allocation), `ses-notification.ts` (SNS/SES event parse) + unit tests.
- [x] T-34 `lib/messaging/ses.ts` (pooled SES SMTP, List-Unsubscribe headers, SES id) + `sns.ts` (signature verify); dispatch routes MARKETING email to SES and passes subject/unsubscribe URL.
- [x] T-35 Actions: launch email campaign (audience, subject, daily plan, dedupe by address), send test, unsubscribe by token; SES webhook branch (delivery/bounce/complaint); campaign report query.
- [x] T-36 UI: campaign builder (name, subject, audience, test send, plan), campaign report list, public `/unsubscribe/[token]` page + one-click API.
- [x] T-37 WhatsApp layout (FR-38): `waLayout` column + migration; pure `wa-layout` domain (zod shape, Meta limits, Meta version, send values); save action + event + audit; layout editor in the template row.
- [x] T-38 WhatsApp header/button sending (FR-39): capture header/button values at enqueue; worker builds Meta components; bill PDF uploaded via Meta media API; bill share sends the invoice id on WhatsApp; "Stop promotions" tap = STOP.

## E2E
- [x] T-24 Journey: booking → confirmation queued (sandbox) → delivery webhook → status DELIVERED; opt-out suppresses marketing. (AC-1/2/5/9)

## Done
- [x] T-25 `/review-module` clean; every AC → green test; DoD satisfied.
