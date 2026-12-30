/**
 * Messaging worker — 12 T-9/T-10/T-12 (FR-4/5/7/9, AC-2/3/4/7).
 *
 * `dispatchQueuedMessages` sends QUEUED MessageLogs via the resolved
 * MessagingProvider. Sandbox (mock) makes NO external call and advances the
 * status QUEUED→SENT→DELIVERED deterministically (FR-4). Live calls
 * `sendTemplate`; success → SENT + providerRef (DELIVERED arrives by webhook),
 * error → retry with backoff, dead-letter + admin alert on exhaustion (FR-7). A
 * live WhatsApp/SMS send without an approved providerTemplateId is blocked (FR-9).
 *
 * `scheduleTick` computes due scheduled sends idempotently per (reservation,
 * automation) (FR-13).
 */
import { Prisma, type PrismaClient } from "@prisma/client";
import { runWithSystemContext } from "@/lib/context";
import { writeAudit } from "@/lib/audit";
import { alertAdmin } from "@/lib/alerts";
import { logger } from "@/lib/logger";
import { pickMessagingAccount, resolveMessagingProvider, type OutboundMessage, type TemplateHeader } from "@/lib/messaging";
import type { MessagingAccountConfig } from "@/lib/messaging";
import { dueScheduledSends } from "./domain/schedule";
import { headerPlan, readButtonParams } from "./domain/wa-layout";
import { readWaLayout } from "./schema";
import { buildRenderContext, renderAndEnqueue } from "./outbox";
import { loadGuest, loadProperty, resolveToAddress, templatesForKey } from "./internal";

/** Retry a failing live send this many times before dead-lettering (FR-7). */
export const MAX_SEND_ATTEMPTS = 5;

const LIVE_TEMPLATE_CHANNELS = new Set(["WHATSAPP", "SMS"]);

/** Staff-readable reason when a bill-PDF template has no bill to carry (12 FR-39). */
export const BILL_PDF_MISSING =
  "This WhatsApp template sends the guest's bill PDF, but no bill came with it. Share it from the bill (Share → WhatsApp) or use a template without the bill header.";

/**
 * The bill PDF for an email (06 FR-8c), rendered fresh in memory by billing so
 * the worker needs no access to the app's file store. Loaded lazily so the PDF
 * renderer only loads when a bill is actually attached. A failure here never
 * blocks the message: the email still goes, without the file, and it is logged.
 */
async function invoiceAttachment(invoiceId: string): Promise<OutboundMessage["attachments"]> {
  try {
    const { invoicePdfForEmail } = await import("@/features/billing/invoice-pdf-store");
    const pdf = await invoicePdfForEmail(invoiceId);
    return pdf ? [{ filename: pdf.filename, content: pdf.content, contentType: "application/pdf" }] : undefined;
  } catch (e) {
    logger.error("comms.attach_invoice_failed", { invoiceId, reason: e instanceof Error ? e.message : "unknown" });
    return undefined;
  }
}

export type DispatchResult = { fetched: number; sent: number; failed: number; deadLettered: number; blocked: number };

export async function dispatchQueuedMessages(
  db: PrismaClient,
  options: { now?: Date; batchSize?: number } = {},
): Promise<DispatchResult> {
  const now = options.now ?? new Date();
  const batchSize = options.batchSize ?? 100;

  const due = { status: "QUEUED", deadLetteredAt: null, OR: [{ scheduledFor: null }, { scheduledFor: { lte: now } }] };
  // Guest-facing transactional messages (bills, confirmations, replies) go first; a
  // 2,000-email campaign (12 FR-35) only fills what is left of the batch, so it can
  // never hold a bill back for minutes.
  const urgent = await db.messageLog.findMany({
    where: { AND: [due, { OR: [{ category: null }, { category: { not: "MARKETING" } }] }] },
    orderBy: { createdAt: "asc" },
    take: batchSize,
  });
  const marketing =
    urgent.length < batchSize
      ? await db.messageLog.findMany({ where: { AND: [due, { category: "MARKETING" }] }, orderBy: { createdAt: "asc" }, take: batchSize - urgent.length })
      : [];
  const rows = [...urgent, ...marketing];

  const result: DispatchResult = { fetched: rows.length, sent: 0, failed: 0, deadLettered: 0, blocked: 0 };

  for (const row of rows) {
    // The rendered body + orgId live on the triggering MessageQueued event.
    const event = row.triggeredByEvent
      ? await db.domainEvent.findUnique({ where: { id: row.triggeredByEvent }, select: { orgId: true, payload: true } })
      : null;
    if (!event) {
      await db.messageLog.update({ where: { id: row.id }, data: { status: "FAILED", error: "MISSING_BODY_EVENT", deadLetteredAt: now } });
      result.deadLettered += 1;
      continue;
    }
    const orgId = event.orgId;
    const payload = (event.payload ?? {}) as Record<string, unknown>;
    const body = String(payload.body ?? "");
    // A WhatsApp inbox reply / auto-reply is a free-text SESSION message (12 FR-26):
    // no approved template needed — the inbox already checked the 24-hour window.
    const session = payload.session === true;
    const waMessageId = typeof payload.whatsAppMessageId === "string" ? payload.whatsAppMessageId : null;

    // 12 FR-33: marketing email → SES when live; everything else → the regular account.
    const accounts = await db.messagingAccount.findMany({ where: { orgId, channel: row.channel }, orderBy: { id: "asc" } });
    const account = pickMessagingAccount(accounts, row.channel, row.category);
    const provider = resolveMessagingProvider(
      account ? { channel: account.channel, provider: account.provider, mode: account.mode, config: account.config as unknown as MessagingAccountConfig } : null,
    );

    // FR-9: live WhatsApp/SMS requires an approved providerTemplateId.
    let providerTemplateId: string | null = null;
    let templateLanguage: string | null = null;
    let waLayoutRaw: unknown = null;
    if (row.templateKey && !session) {
      const templates = await templatesForKey(orgId, row.templateKey);
      const linked = templates.find((t) => t.channel === row.channel && t.providerTemplateId);
      providerTemplateId = linked?.providerTemplateId ?? null;
      templateLanguage = linked?.language ?? null;
      waLayoutRaw = linked?.waLayout ?? null;
    }
    // 12 FR-32: the variable values captured at enqueue, in Meta's {{1}}..{{n}} order.
    const templateParams = Array.isArray(payload.templateParams) ? payload.templateParams.map((p) => String(p)) : undefined;
    if (provider.isLive && LIVE_TEMPLATE_CHANNELS.has(row.channel) && !providerTemplateId && !session) {
      await runWithSystemContext(orgId, () =>
        db.$transaction(async (tx) => {
          await tx.messageLog.update({ where: { id: row.id }, data: { status: "FAILED", error: "TEMPLATE_NOT_APPROVED", deadLetteredAt: now } });
          await writeAudit(tx, { action: "communication:send", entityType: "MessageLog", entityId: row.id, propertyId: row.propertyId, orgId, after: { status: "FAILED", error: "TEMPLATE_NOT_APPROVED" } });
        }),
      );
      result.blocked += 1;
      continue;
    }

    const attachInvoiceId = (event.payload as Record<string, unknown>)?.attachInvoiceId;
    const attachments =
      row.channel === "EMAIL" && typeof attachInvoiceId === "string" ? await invoiceAttachment(attachInvoiceId) : undefined;

    // 12 FR-39: WhatsApp header + dynamic URL buttons (live only — sandbox sends the body).
    let templateHeader: TemplateHeader | null = null;
    const templateButtons = row.channel === "WHATSAPP" && !session ? readButtonParams(payload.waButtonParams) : undefined;
    if (provider.isLive && row.channel === "WHATSAPP" && !session) {
      const plan = headerPlan(readWaLayout(waLayoutRaw), typeof payload.waHeaderText === "string" ? payload.waHeaderText : undefined);
      if (plan.type === "bill") {
        const pdf = typeof attachInvoiceId === "string" ? (await invoiceAttachment(attachInvoiceId))?.[0] : undefined;
        if (!pdf) {
          // Retrying cannot conjure a bill — fail now, with the reason staff can act on.
          await runWithSystemContext(orgId, () =>
            db.$transaction(async (tx) => {
              await tx.messageLog.update({ where: { id: row.id }, data: { status: "FAILED", error: BILL_PDF_MISSING, deadLetteredAt: now } });
              await writeAudit(tx, { action: "communication:send", entityType: "MessageLog", entityId: row.id, propertyId: row.propertyId, orgId, after: { status: "FAILED", error: "BILL_PDF_MISSING" } });
            }),
          );
          result.blocked += 1;
          continue;
        }
        templateHeader = { type: "document", file: pdf };
      } else if (plan.type !== "none") {
        templateHeader = plan;
      }
    }
    // 12 FR-34/36: a campaign's own subject + the guest's one-click unsubscribe link.
    const subject = typeof payload.subject === "string" ? payload.subject : null;
    const unsubscribeUrl = typeof payload.unsubscribeUrl === "string" ? payload.unsubscribeUrl : null;
    const message: OutboundMessage = { channel: row.channel, toAddress: row.toAddress, body, providerTemplateId, templateLanguage, templateParams, templateHeader, templateButtons, templateKey: row.templateKey, attachments, subject, unsubscribeUrl };
    const send = session ? await provider.sendSession(message) : await provider.sendTemplate(message);

    if (send.ok) {
      // Sandbox (mock) is not live → deterministic DELIVERED with no webhook.
      const finalStatus = provider.isLive ? "SENT" : "DELIVERED";
      await runWithSystemContext(orgId, () =>
        db.$transaction(async (tx) => {
          await tx.messageLog.update({ where: { id: row.id }, data: { status: finalStatus, providerRef: send.providerRef, error: null, attempts: row.attempts + 1 } });
          if (waMessageId) await tx.whatsAppMessage.update({ where: { id: waMessageId }, data: { status: finalStatus, providerMessageId: send.providerRef } });
          await writeAudit(tx, { action: "communication:send", entityType: "MessageLog", entityId: row.id, propertyId: row.propertyId, orgId, after: { status: finalStatus } });
        }),
      );
      result.sent += 1;
      continue;
    }

    // Failure: retry with backoff (leave QUEUED) until the cap, then dead-letter.
    const attempts = row.attempts + 1;
    const deadLetter = attempts >= MAX_SEND_ATTEMPTS;
    await runWithSystemContext(orgId, () =>
      db.$transaction(async (tx) => {
        await tx.messageLog.update({
          where: { id: row.id },
          data: { status: deadLetter ? "FAILED" : "QUEUED", error: send.error, attempts, deadLetteredAt: deadLetter ? now : null },
        });
        if (deadLetter && waMessageId) await tx.whatsAppMessage.update({ where: { id: waMessageId }, data: { status: "FAILED" } });
        if (deadLetter) {
          await writeAudit(tx, { action: "communication:send", entityType: "MessageLog", entityId: row.id, propertyId: row.propertyId, orgId, after: { status: "FAILED", attempts } });
        }
      }),
    );
    result.failed += 1;
    if (deadLetter) {
      result.deadLettered += 1;
      await alertAdmin({ severity: "warning", code: "comms.dead_letter", title: "A message could not be delivered", detail: { messageLogId: row.id, channel: row.channel, attempts } });
    }
  }

  return result;
}

export type ScheduleTickResult = { automations: number; due: number; enqueued: number };

/** Anchor field per category: check-in for before/during, check-out for after. */
function anchorFor(category: string, r: { checkInDate: Date; checkOutDate: Date; checkInAt: Date | null; checkOutAt: Date | null }): Date {
  if (category === "AFTER_CHECKOUT") return r.checkOutAt ?? r.checkOutDate;
  return r.checkInAt ?? r.checkInDate;
}

export async function scheduleTick(db: PrismaClient, options: { now?: Date } = {}): Promise<ScheduleTickResult> {
  const now = options.now ?? new Date();
  const automations = await db.messageAutomation.findMany({ where: { isActive: true, triggerEvent: null, scheduleOffsetMinutes: { not: null } } });
  const result: ScheduleTickResult = { automations: automations.length, due: 0, enqueued: 0 };

  for (const automation of automations) {
    const orgId = automation.orgId;
    const offset = automation.scheduleOffsetMinutes ?? 0;
    const afterCheckout = automation.category === "AFTER_CHECKOUT";
    const statuses = afterCheckout ? (["CHECKED_OUT", "IN_HOUSE"] as const) : (["CONFIRMED", "IN_HOUSE"] as const);

    const reservations = await db.reservation.findMany({
      where: { property: { orgId }, status: { in: [...statuses] } },
      select: { id: true, guestId: true, propertyId: true, checkInDate: true, checkOutDate: true, checkInAt: true, checkOutAt: true },
      take: 2_000,
    });

    const due = dueScheduledSends({
      reservations: reservations.map((r) => ({ reservationId: r.id, guestId: r.guestId, anchor: anchorFor(automation.category, r) })),
      offsetMinutes: offset,
      now,
    });
    result.due += due.length;

    const byId = new Map(reservations.map((r) => [r.id, r]));
    const templates = await templatesForKey(orgId, automation.templateKey);
    const template = templates.find((t) => t.channel === automation.channel && t.language === "en") ?? templates.find((t) => t.channel === automation.channel);
    if (!template) continue;

    for (const send of due) {
      const reservation = byId.get(send.reservationId);
      if (!reservation) continue;
      const guest = await loadGuest(orgId, send.guestId);
      if (!guest) continue;
      const toAddress = resolveToAddress(automation.channel, guest);
      if (!toAddress) continue;
      const property = await loadProperty(reservation.propertyId);
      const context = buildRenderContext(guest, property, {
        checkInDate: reservation.checkInDate.toISOString().slice(0, 10),
        checkOutDate: reservation.checkOutDate.toISOString().slice(0, 10),
      });

      const key = `comms:schedule:${automation.id}:${send.reservationId}`;
      // Idempotency per (automation, reservation) — standalone insert first.
      try {
        await db.integrationInbox.create({ data: { provider: "comms:schedule", externalId: key, type: "ScheduledSend", payload: {}, processedAt: now }, select: { id: true } });
      } catch (e) {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") continue;
        throw e;
      }
      await runWithSystemContext(orgId, () =>
        db.$transaction((tx) =>
          renderAndEnqueue(tx, {
            propertyId: reservation.propertyId,
            guestId: send.guestId,
            channel: automation.channel,
            category: automation.category,
            templateKey: automation.templateKey,
            toAddress,
            body: template.body,
            waLayout: template.waLayout,
            context,
            scheduledFor: null,
          }),
        ),
      );
      result.enqueued += 1;
    }
  }

  logger.info("comms.schedule_tick", { ...result });
  return result;
}
