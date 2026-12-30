/**
 * Outbox enqueue helpers — 12 (FR-3/FR-15/FR-18). NOT a "use server" module.
 *
 * The rendered body is carried on the emitted `MessageQueued` domain event's
 * payload (an append-only store), NOT on the MessageLog row — the MessageLog is
 * metadata only (the schema has no body column, by design). The messaging worker
 * re-reads that event to obtain the body at dispatch time, keeping sending fully
 * off the originating write path (FR-3).
 */
import { emitEvent } from "@/lib/events";
import { writeAudit } from "@/lib/audit";
import type { AutomationCategory, Channel, Prisma } from "@prisma/client";
import { renderTemplate, type RenderContext } from "./domain/render";
import { templateParams } from "./domain/wa-template";
import { waSendValues, type WaSendValues } from "./domain/wa-layout";
import { readWaLayout } from "./schema";
import type { GuestContact, PropertyMerge } from "./internal";

/** A Prisma tx client that can write a MessageLog + audit + event. */
type Tx = Prisma.TransactionClient;

/**
 * Build the flat render context: guest name, the §11 per-property merge fields
 * (FR-24), and any scalar values carried on the triggering event payload
 * (checkInDate, roomNumber, balanceDuePaise, invoiceNo, couponCode, …). Objects
 * and nested values on the payload are ignored — only primitives merge in.
 */
export function buildRenderContext(
  guest: Pick<GuestContact, "fullName"> | null,
  property: PropertyMerge | null,
  payload: Record<string, unknown> = {},
  extra: RenderContext = {},
): RenderContext {
  const ctx: RenderContext = {};
  for (const [k, v] of Object.entries(payload)) {
    if (v === null) ctx[k] = null;
    else if (typeof v === "string" || typeof v === "number") ctx[k] = v;
    else if (typeof v === "bigint") ctx[k] = v.toString();
  }
  if (guest) ctx.guestName = guest.fullName;
  if (property) {
    ctx.propertyName = property.name;
    ctx.propertyCity = property.city;
    ctx.wifiSsid = property.wifiSsid;
    ctx.wifiPassword = property.wifiPassword;
    ctx.houseRules = property.houseRules;
    ctx.emergencyContact = property.emergencyContact;
    ctx.locationMapUrl = property.locationMapUrl;
    ctx.checkInInstructions = property.checkInInstructions;
  }
  return { ...ctx, ...extra };
}

export type EnqueueArgs = {
  propertyId: string | null;
  guestId: string | null;
  channel: Channel;
  category: AutomationCategory | null;
  templateKey: string;
  toAddress: string;
  body: string;
  scheduledFor?: Date | null;
  /** Attach this invoice's PDF when the worker sends (EMAIL only, 06 FR-8c). */
  attachInvoiceId?: string | null;
  /** WhatsApp inbox: a free-text session message tied to an inbox row (12 FR-26/28). */
  whatsAppMessageId?: string | null;
  /** WhatsApp template parameters in Meta's {{1}}..{{n}} order (12 FR-32). */
  templateParams?: string[];
  /** WhatsApp header-text + dynamic-URL values (12 FR-39), captured at enqueue. */
  waValues?: WaSendValues;
  /** Mass email (12 FR-34/36/37): the campaign, its subject, the guest's unsubscribe link. */
  campaignId?: string | null;
  subject?: string | null;
  unsubscribeUrl?: string | null;
};

/**
 * Enqueue a rendered message: create a QUEUED MessageLog, emit `MessageQueued`
 * (carrying the body for the worker), backfill `triggeredByEvent`, audit.
 * Returns the MessageLog id.
 */
export async function enqueueRendered(tx: Tx, args: EnqueueArgs): Promise<string> {
  const log = await tx.messageLog.create({
    data: {
      propertyId: args.propertyId,
      guestId: args.guestId,
      channel: args.channel,
      category: args.category,
      templateKey: args.templateKey,
      toAddress: args.toAddress,
      status: "QUEUED",
      scheduledFor: args.scheduledFor ?? null,
      campaignId: args.campaignId ?? null,
    },
    select: { id: true },
  });

  const eventId = await emitEvent(tx, {
    type: "MessageQueued",
    aggregateId: log.id,
    propertyId: args.propertyId,
    // body is content, not a log line — stored on the event for the worker.
    payload: {
      messageLogId: log.id, channel: args.channel, templateKey: args.templateKey, category: args.category, body: args.body,
      ...(args.attachInvoiceId ? { attachInvoiceId: args.attachInvoiceId } : {}),
      ...(args.whatsAppMessageId ? { session: true, whatsAppMessageId: args.whatsAppMessageId } : {}),
      ...(args.templateParams ? { templateParams: args.templateParams } : {}),
      ...(args.waValues?.headerText !== undefined ? { waHeaderText: args.waValues.headerText } : {}),
      ...(args.waValues?.buttonParams ? { waButtonParams: args.waValues.buttonParams } : {}),
      ...(args.subject ? { subject: args.subject } : {}),
      ...(args.unsubscribeUrl ? { unsubscribeUrl: args.unsubscribeUrl } : {}),
    },
  });

  await tx.messageLog.update({ where: { id: log.id }, data: { triggeredByEvent: eventId } });
  await writeAudit(tx, {
    action: "communication:send",
    entityType: "MessageLog",
    entityId: log.id,
    propertyId: args.propertyId,
    // No toAddress / body in the audit snapshot (FR-15 PII minimization).
    after: { channel: args.channel, templateKey: args.templateKey, category: args.category, status: "QUEUED" },
  });
  return log.id;
}

/**
 * Record a message that could not be rendered (FR-18/AC-16): a FAILED,
 * dead-lettered MessageLog with the error code — and NO send. Never a partial
 * or blank message reaches a guest.
 */
export async function deadLetterRender(
  tx: Tx,
  args: Omit<EnqueueArgs, "body" | "scheduledFor" | "attachInvoiceId" | "whatsAppMessageId" | "templateParams" | "waValues" | "subject" | "unsubscribeUrl"> & { error: string },
): Promise<string> {
  const log = await tx.messageLog.create({
    data: {
      propertyId: args.propertyId,
      guestId: args.guestId,
      channel: args.channel,
      category: args.category,
      templateKey: args.templateKey,
      toAddress: args.toAddress,
      status: "FAILED",
      error: args.error,
      deadLetteredAt: new Date(),
      campaignId: args.campaignId ?? null,
    },
    select: { id: true },
  });
  await writeAudit(tx, {
    action: "communication:send",
    entityType: "MessageLog",
    entityId: log.id,
    propertyId: args.propertyId,
    after: { channel: args.channel, templateKey: args.templateKey, status: "FAILED", error: args.error },
  });
  return log.id;
}

/**
 * Render + enqueue in one step, dead-lettering on a missing variable. Returns the
 * MessageLog id and whether it was dead-lettered.
 */
export async function renderAndEnqueue(
  tx: Tx,
  /** `waLayout`: the WhatsApp template's stored header/footer/buttons (12 FR-38), if any. */
  args: Omit<EnqueueArgs, "body" | "waValues"> & { body: string; context: RenderContext; waLayout?: unknown },
): Promise<{ id: string; deadLettered: boolean }> {
  try {
    const rendered = renderTemplate(args.body, args.context);
    // WhatsApp: capture the variable values in Meta's {{1}}..{{n}} order now —
    // the worker only has the rendered text, and an approved template needs them.
    const wa = args.channel === "WHATSAPP";
    const params = wa ? templateParams(args.body, args.context) : undefined;
    const waValues = wa ? waSendValues(readWaLayout(args.waLayout), args.context) : undefined;
    const { waLayout: _layout, ...rest } = args;
    const id = await enqueueRendered(tx, { ...rest, body: rendered, templateParams: params, waValues });
    return { id, deadLettered: false };
  } catch (e) {
    // Re-throw non-render errors; only RENDER_MISSING_VAR dead-letters here.
    const code = (e as { code?: string })?.code;
    if (code !== "RENDER_MISSING_VAR") throw e;
    const id = await deadLetterRender(tx, {
      propertyId: args.propertyId,
      guestId: args.guestId,
      channel: args.channel,
      category: args.category,
      templateKey: args.templateKey,
      toAddress: args.toAddress,
      campaignId: args.campaignId ?? null,
      error: "RENDER_MISSING_VAR",
    });
    return { id, deadLettered: true };
  }
}
