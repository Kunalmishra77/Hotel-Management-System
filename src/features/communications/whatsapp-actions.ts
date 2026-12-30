"use server";

/**
 * WhatsApp inbox actions — 12 FR-28..31 (client, 29 Dec 2026).
 * zod → requireUser → authorize → transaction (request context) → event + audit.
 * A reply is never sent inline: it is queued through the outbox and the worker
 * sends it as a WhatsApp session message (only inside Meta's 24 h window).
 */
import { randomUUID } from "node:crypto";
import { requireUser } from "@/lib/auth";
import { authorize } from "@/lib/permissions";
import { writeAudit } from "@/lib/audit";
import { emitEvent } from "@/lib/events";
import { DomainError, ErrorCode, NotFoundError } from "@/lib/errors";
import { toResult, type Result } from "@/lib/result";
import { metaCloudConfigured } from "@/lib/messaging/meta-cloud";
import { isValidMetaTemplateRef } from "@/lib/messaging/meta-template";
import { commsDb, withCommsContext } from "./internal";
import { sessionOpen } from "./domain/auto-reply";
import { ingestInboundWhatsApp, queueWhatsAppText } from "./whatsapp-inbox";
import { conversationScope } from "./whatsapp-queries";
import { Prisma } from "@prisma/client";
import { isEmptyLayout, layoutProblem } from "./domain/wa-layout";
import { linkWhatsAppTemplateSchema, saveWhatsAppLayoutSchema, markWhatsAppReadSchema, replyWhatsAppSchema, saveWhatsAppSettingsSchema, simulateInboundWhatsAppSchema } from "./schema";

export async function replyWhatsApp(input: unknown): Promise<Result<{ messageId: string }>> {
  return toResult(async () => {
    const data = replyWhatsAppSchema.parse(input);
    const user = await requireUser();
    const conv = await commsDb().whatsAppConversation.findFirst({ where: { AND: [conversationScope(user), { id: data.conversationId }] } });
    if (!conv) throw new NotFoundError("Conversation not found");
    authorize(user, "communication:send", conv.propertyId);
    // Meta allows free-text only within 24 h of the guest's last message (FR-28).
    if (!sessionOpen(conv.lastInboundAt, new Date())) {
      { const msg = "The guest last wrote more than 24 hours ago. WhatsApp only allows a free reply within 24 hours; call the guest or send an approved template."; throw new DomainError(ErrorCode.VALIDATION_FAILED, msg, { publicMessage: msg }); }
    }
    return withCommsContext(user, () =>
      commsDb().$transaction(async (tx) => {
        const messageId = await queueWhatsAppText(tx, conv, data.body, { autoReply: false, userId: user.userId, userName: user.name });
        await writeAudit(tx, { action: "communication:send", entityType: "WhatsAppMessage", entityId: messageId, propertyId: conv.propertyId, after: { direction: "OUT", conversationId: conv.id } });
        return { messageId };
      }),
    );
  });
}

export async function markWhatsAppRead(input: unknown): Promise<Result<{ conversationId: string }>> {
  return toResult(async () => {
    const data = markWhatsAppReadSchema.parse(input);
    const user = await requireUser();
    authorize(user, "communication:send", null);
    const r = await commsDb().whatsAppConversation.updateMany({ where: { AND: [conversationScope(user), { id: data.conversationId }] }, data: { unreadCount: 0 } });
    if (r.count === 0) throw new NotFoundError("Conversation not found");
    // Read-marking is UI state, not a business mutation — no event/audit.
    return { conversationId: data.conversationId };
  });
}

export async function saveWhatsAppSettings(input: unknown): Promise<Result<{ enabled: boolean }>> {
  return toResult(async () => {
    const data = saveWhatsAppSettingsSchema.parse(input);
    const user = await requireUser();
    authorize(user, "communication:template-manage", null);
    return withCommsContext(user, () =>
      commsDb().$transaction(async (tx) => {
        const before = await tx.whatsAppSettings.findUnique({ where: { orgId: user.orgId } });
        const row = await tx.whatsAppSettings.upsert({
          where: { orgId: user.orgId },
          create: { orgId: user.orgId, timezone: "Asia/Kolkata", ...data, updatedById: user.userId },
          update: { ...data, updatedById: user.userId },
        });
        await emitEvent(tx, { type: "WhatsAppSettingsChanged", aggregateId: row.id, payload: { enabled: row.enabled } });
        await writeAudit(tx, { action: "communication:template-manage", entityType: "WhatsAppSettings", entityId: row.id, before, after: row });
        return { enabled: row.enabled };
      }),
    );
  });
}

/** Sandbox only (FR-31): pretend a guest wrote in, to try the inbox + auto-reply without Meta. */
export async function simulateInboundWhatsApp(input: unknown): Promise<Result<{ stored: boolean }>> {
  return toResult(async () => {
    const data = simulateInboundWhatsAppSchema.parse(input);
    const user = await requireUser();
    authorize(user, "communication:template-manage", null);
    if (metaCloudConfigured()) { const msg = "WhatsApp is live — test by messaging the business number from a phone."; throw new DomainError(ErrorCode.VALIDATION_FAILED, msg, { publicMessage: msg }); }
    let digits = data.from.replace(/\D/g, "");
    if (digits.length === 10) digits = `91${digits}`;
    const outcome = await ingestInboundWhatsApp(user.orgId, { from: digits, id: `sim-${randomUUID()}`, at: new Date(), text: data.text, profileName: data.name || null });
    return { stored: outcome === "stored" };
  });
}

/**
 * 12 FR-32 — link a WhatsApp template to the name Meta approved it under
 * ("booking_confirmation" or "booking_confirmation:en_US"); null unlinks it.
 */
export async function linkWhatsAppTemplate(input: unknown): Promise<Result<{ id: string; providerTemplateId: string | null }>> {
  return toResult(async () => {
    const data = linkWhatsAppTemplateSchema.parse(input);
    const user = await requireUser();
    authorize(user, "communication:template-manage", null);
    const ref = data.providerTemplateId ? data.providerTemplateId : null;
    if (ref && !isValidMetaTemplateRef(ref)) {
      const msg = "Use the template name exactly as on Meta: small letters, numbers and _ only (add :en_US only if Meta shows that language).";
      throw new DomainError(ErrorCode.VALIDATION_FAILED, msg, { publicMessage: msg });
    }
    return withCommsContext(user, () =>
      commsDb().$transaction(async (tx) => {
        const before = await tx.messageTemplate.findFirst({ where: { id: data.templateId, orgId: user.orgId, channel: "WHATSAPP" } });
        if (!before) throw new NotFoundError("WhatsApp template not found");
        const row = await tx.messageTemplate.update({ where: { id: before.id }, data: { providerTemplateId: ref }, select: { id: true, key: true, providerTemplateId: true } });
        await emitEvent(tx, { type: "WhatsAppTemplateLinked", aggregateId: row.id, payload: { key: row.key, linked: !!ref } });
        await writeAudit(tx, { action: "communication:template-manage", entityType: "MessageTemplate", entityId: row.id, before: { providerTemplateId: before.providerTemplateId }, after: { providerTemplateId: ref } });
        return { id: row.id, providerTemplateId: row.providerTemplateId };
      }),
    );
  });
}

/**
 * 12 FR-38 — save a WhatsApp template's header / footer / buttons (null or empty
 * = body only). Meta's limits are checked here so a bad layout never reaches Meta.
 */
export async function saveWhatsAppLayout(input: unknown): Promise<Result<{ id: string; hasLayout: boolean }>> {
  return toResult(async () => {
    const data = saveWhatsAppLayoutSchema.parse(input);
    const user = await requireUser();
    authorize(user, "communication:template-manage", null);
    const layout = data.layout && !isEmptyLayout(data.layout) ? data.layout : null;
    const problem = layout ? layoutProblem(layout) : null;
    if (problem) throw new DomainError(ErrorCode.VALIDATION_FAILED, problem, { publicMessage: problem });
    return withCommsContext(user, () =>
      commsDb().$transaction(async (tx) => {
        const before = await tx.messageTemplate.findFirst({ where: { id: data.templateId, orgId: user.orgId, channel: "WHATSAPP" } });
        if (!before) throw new NotFoundError("WhatsApp template not found");
        const row = await tx.messageTemplate.update({
          where: { id: before.id },
          data: { waLayout: layout ?? Prisma.DbNull },
          select: { id: true, key: true },
        });
        await emitEvent(tx, { type: "WhatsAppTemplateLayoutChanged", aggregateId: row.id, payload: { key: row.key, hasLayout: !!layout } });
        await writeAudit(tx, { action: "communication:template-manage", entityType: "MessageTemplate", entityId: row.id, before: { waLayout: before.waLayout }, after: { waLayout: layout } });
        return { id: row.id, hasLayout: !!layout };
      }),
    );
  });
}
