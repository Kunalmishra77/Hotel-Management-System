/**
 * WhatsApp inbox core — 12 FR-28/29/30 (client, 29 Dec 2026). NOT a "use server"
 * module: used by the Meta webhook, the reply action and the sandbox simulator.
 *
 * An inbound message: dedupe on the WhatsApp id → find/create the conversation
 * (keyed phone hash) → link a CRM guest by mobile → store (encrypted) → decide
 * auto-reply / STOP / START → queue any reply through the outbox (the worker
 * sends it as a session message). One transaction, system context, event + audit.
 */
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { runWithSystemContext } from "@/lib/context";
import { emitEvent } from "@/lib/events";
import { writeAudit } from "@/lib/audit";
import { decryptOptional, encryptString, keyedHash } from "@/lib/crypto/encryption";
import { mobileHashOf } from "@/lib/guest-auth/contact";
import { enqueueRendered } from "./outbox";
import { decideAutoReply, DEFAULT_WHATSAPP_SETTINGS, type WhatsAppSettingsValue } from "./domain/auto-reply";
import type { InboundWhatsApp } from "./domain/meta-webhook";

type Tx = Prisma.TransactionClient;

export const STOP_REPLY = "You have been unsubscribed from Woodpecker Apartments offers on WhatsApp. You will still receive messages about your bookings. Reply START to subscribe again.";
export const START_REPLY = "You are subscribed again to Woodpecker Apartments offers on WhatsApp. Reply STOP to unsubscribe.";

const digits = (wa: string) => wa.replace(/\D/g, "");
export const phoneHashOf = (wa: string) => keyedHash(`wa:${digits(wa)}`);

export async function whatsAppSettings(orgId: string): Promise<WhatsAppSettingsValue> {
  const s = await db.unscoped().whatsAppSettings.findUnique({ where: { orgId } });
  if (!s) return DEFAULT_WHATSAPP_SETTINGS;
  return { enabled: s.enabled, officeOpen: s.officeOpen, officeClose: s.officeClose, timezone: s.timezone, inHoursText: s.inHoursText, afterHoursText: s.afterHoursText, cooldownHours: s.cooldownHours };
}

/** A CRM guest whose mobile matches the WhatsApp number (+91…, 91…, 10-digit, 0…). */
async function matchGuest(orgId: string, wa: string): Promise<{ guestId: string; propertyId: string | null } | null> {
  const d = digits(wa);
  const local = d.length === 12 && d.startsWith("91") ? d.slice(2) : null;
  const forms = [`+${d}`, d, ...(local ? [local, `0${local}`, `+91${local}`] : [])];
  const guest = await db.unscoped().guest.findFirst({
    where: { orgId, deletedAt: null, mobileHash: { in: [...new Set(forms.map(mobileHashOf))] } },
    orderBy: { updatedAt: "desc" },
    select: { id: true, reservations: { orderBy: { checkInDate: "desc" }, take: 1, select: { propertyId: true } } },
  });
  return guest ? { guestId: guest.id, propertyId: guest.reservations[0]?.propertyId ?? null } : null;
}

/** Queue an outbound WhatsApp text on a conversation (reply, auto-reply, STOP/START confirmation). */
export async function queueWhatsAppText(
  tx: Tx,
  conv: { id: string; propertyId: string | null; guestId: string | null; phoneEnc: string },
  body: string,
  by: { autoReply: boolean; userId?: string | null; userName?: string | null },
): Promise<string> {
  const msg = await tx.whatsAppMessage.create({
    data: {
      conversationId: conv.id, direction: "OUT", bodyEnc: encryptString(body), status: "QUEUED",
      autoReply: by.autoReply, sentById: by.userId ?? null, sentByName: by.userName ?? null,
    },
    select: { id: true },
  });
  const wa = decryptOptional(conv.phoneEnc) ?? "";
  const logId = await enqueueRendered(tx, {
    propertyId: conv.propertyId, guestId: conv.guestId, channel: "WHATSAPP", category: null,
    templateKey: by.autoReply ? "WHATSAPP_AUTO_REPLY" : "WHATSAPP_REPLY", toAddress: `+${digits(wa)}`, body,
    whatsAppMessageId: msg.id,
  });
  await tx.whatsAppMessage.update({ where: { id: msg.id }, data: { messageLogId: logId } });
  await tx.whatsAppConversation.update({
    where: { id: conv.id },
    data: { lastMessageAt: new Date(), ...(by.autoReply ? { lastAutoReplyAt: new Date() } : { lastStaffReplyAt: new Date(), unreadCount: 0 }) },
  });
  await emitEvent(tx, { type: "WhatsAppReplyQueued", aggregateId: conv.id, propertyId: conv.propertyId, payload: { conversationId: conv.id, messageId: msg.id, autoReply: by.autoReply } });
  return msg.id;
}

export type IngestOutcome = "stored" | "duplicate";

export async function ingestInboundWhatsApp(orgId: string, m: InboundWhatsApp, now: Date = new Date()): Promise<IngestOutcome> {
  const dup = await db.unscoped().whatsAppMessage.findUnique({ where: { providerMessageId: m.id }, select: { id: true } });
  if (dup) return "duplicate";
  const phoneHash = phoneHashOf(m.from);
  const existing = await db.unscoped().whatsAppConversation.findUnique({ where: { orgId_phoneHash: { orgId, phoneHash } } });
  const match = !existing?.guestId ? await matchGuest(orgId, m.from) : null;
  const settings = await whatsAppSettings(orgId);

  return runWithSystemContext(orgId, () =>
    db.unscoped().$transaction(async (tx) => {
      const conv = existing
        ? await tx.whatsAppConversation.update({
            where: { id: existing.id },
            data: {
              lastInboundAt: now, lastMessageAt: now, unreadCount: { increment: 1 },
              ...(m.profileName ? { profileNameEnc: encryptString(m.profileName) } : {}),
              ...(match ? { guestId: match.guestId, propertyId: match.propertyId } : {}),
            },
          })
        : await tx.whatsAppConversation.create({
            data: {
              orgId, phoneHash, phoneEnc: encryptString(digits(m.from)), profileNameEnc: m.profileName ? encryptString(m.profileName) : null,
              guestId: match?.guestId ?? null, propertyId: match?.propertyId ?? null, lastInboundAt: now, lastMessageAt: now, unreadCount: 1,
            },
          });
      const msg = await tx.whatsAppMessage.create({
        data: { conversationId: conv.id, direction: "IN", bodyEnc: encryptString(m.text), providerMessageId: m.id, status: "RECEIVED" },
        select: { id: true },
      });
      // No message text / number in the event or audit (PII minimisation).
      await emitEvent(tx, { type: "WhatsAppMessageReceived", aggregateId: conv.id, propertyId: conv.propertyId, payload: { conversationId: conv.id, messageId: msg.id, guestId: conv.guestId } });
      await writeAudit(tx, { action: "communication:send", entityType: "WhatsAppMessage", entityId: msg.id, propertyId: conv.propertyId, orgId, after: { direction: "IN", conversationId: conv.id } });

      const decision = decideAutoReply({ settings, text: m.text, now, lastAutoReplyAt: existing?.lastAutoReplyAt ?? null, lastStaffReplyAt: existing?.lastStaffReplyAt ?? null });
      if (decision.kind === "stop" || decision.kind === "start") {
        const marketingStatus = decision.kind === "stop" ? "OPTED_OUT" : "GRANTED";
        if (conv.guestId) {
          await tx.communicationConsent.upsert({
            where: { guestId_channel: { guestId: conv.guestId, channel: "WHATSAPP" } },
            create: { guestId: conv.guestId, channel: "WHATSAPP", marketingStatus },
            update: { marketingStatus },
          });
          await emitEvent(tx, { type: "ConsentChanged", aggregateId: conv.guestId, payload: { channel: "WHATSAPP", marketingStatus, source: "whatsapp-keyword" } });
          await writeAudit(tx, { action: "communication:send", entityType: "CommunicationConsent", entityId: `${conv.guestId}:WHATSAPP`, orgId, after: { marketingStatus, channel: "WHATSAPP" } });
        }
        await queueWhatsAppText(tx, conv, decision.kind === "stop" ? STOP_REPLY : START_REPLY, { autoReply: true });
      } else if (decision.kind === "reply") {
        await queueWhatsAppText(tx, conv, decision.body, { autoReply: true });
      }
      return "stored" as const;
    }),
  );
}

/** A delivery status from Meta → the inbox message (deduped by being idempotent). */
export async function applyWhatsAppStatus(providerMessageId: string, status: string): Promise<boolean> {
  const r = await db.unscoped().whatsAppMessage.updateMany({ where: { providerMessageId, direction: "OUT" }, data: { status } });
  return r.count > 0;
}
