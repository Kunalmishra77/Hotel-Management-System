/**
 * WhatsApp inbox reads — 12 FR-28 (client, 29 Dec 2026). The page authorizes
 * (`communication:send`) first. Conversations are org-wide rows; a conversation
 * linked to a guest stay is visible only to staff whose property scope covers
 * that property; an unlinked one (propertyId null) is visible to every sender.
 * Numbers + bodies are decrypted here for staff who reply — never logged.
 */
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { decryptOptional } from "@/lib/crypto/encryption";
import { metaCloudConfigured } from "@/lib/messaging/meta-cloud";
import type { SessionClaims } from "@/lib/auth/claims";
import { sessionOpen } from "./domain/auto-reply";
import { whatsAppSettings } from "./whatsapp-inbox";

export function conversationScope(user: SessionClaims): Prisma.WhatsAppConversationWhereInput {
  if (user.propertyScope.kind === "ALL_IN_ORG") return { orgId: user.orgId };
  return { orgId: user.orgId, OR: [{ propertyId: null }, { propertyId: { in: [...user.accessiblePropertyIds] } }] };
}

export type ConversationRow = {
  id: string;
  phone: string;
  name: string;
  guestId: string | null;
  propertyName: string | null;
  lastMessageAt: Date;
  unreadCount: number;
  preview: string;
  windowOpen: boolean;
};

export async function listWhatsAppConversations(user: SessionClaims, limit = 60): Promise<ConversationRow[]> {
  const rows = await db.unscoped().whatsAppConversation.findMany({
    where: conversationScope(user),
    orderBy: { lastMessageAt: "desc" },
    take: Math.min(limit, 200),
    include: {
      guest: { select: { fullName: true } },
      messages: { orderBy: { createdAt: "desc" }, take: 1, select: { bodyEnc: true, direction: true } },
    },
  });
  const propIds = [...new Set(rows.map((r) => r.propertyId).filter((x): x is string => !!x))];
  const props = propIds.length ? await db.unscoped().property.findMany({ where: { id: { in: propIds } }, select: { id: true, name: true } }) : [];
  const propName = new Map(props.map((p) => [p.id, p.name]));
  const now = new Date();
  return rows.map((r) => {
    const phone = decryptOptional(r.phoneEnc) ?? "";
    const last = r.messages[0];
    const text = last ? decryptOptional(last.bodyEnc) ?? "" : "";
    return {
      id: r.id,
      phone: phone ? `+${phone}` : "",
      name: r.guest?.fullName ?? decryptOptional(r.profileNameEnc) ?? (phone ? `+${phone}` : "Unknown"),
      guestId: r.guestId,
      propertyName: r.propertyId ? propName.get(r.propertyId) ?? null : null,
      lastMessageAt: r.lastMessageAt,
      unreadCount: r.unreadCount,
      preview: `${last?.direction === "OUT" ? "You: " : ""}${text}`.slice(0, 90),
      windowOpen: sessionOpen(r.lastInboundAt, now),
    };
  });
}

export type ThreadMessage = {
  id: string;
  direction: "IN" | "OUT";
  body: string;
  at: Date;
  status: string;
  autoReply: boolean;
  sentByName: string | null;
};

export async function getWhatsAppThread(user: SessionClaims, conversationId: string): Promise<{ conversation: ConversationRow; messages: ThreadMessage[] } | null> {
  const c = await db.unscoped().whatsAppConversation.findFirst({
    where: { AND: [conversationScope(user), { id: conversationId }] },
    include: { guest: { select: { fullName: true } } },
  });
  if (!c) return null;
  const msgs = await db.unscoped().whatsAppMessage.findMany({
    where: { conversationId: c.id },
    orderBy: { createdAt: "desc" },
    take: 200,
  });
  const prop = c.propertyId ? await db.unscoped().property.findUnique({ where: { id: c.propertyId }, select: { name: true } }) : null;
  const phone = decryptOptional(c.phoneEnc) ?? "";
  return {
    conversation: {
      id: c.id,
      phone: phone ? `+${phone}` : "",
      name: c.guest?.fullName ?? decryptOptional(c.profileNameEnc) ?? (phone ? `+${phone}` : "Unknown"),
      guestId: c.guestId,
      propertyName: prop?.name ?? null,
      lastMessageAt: c.lastMessageAt,
      unreadCount: c.unreadCount,
      preview: "",
      windowOpen: sessionOpen(c.lastInboundAt, new Date()),
    },
    messages: msgs.reverse().map((m) => ({
      id: m.id,
      direction: m.direction === "OUT" ? "OUT" : "IN",
      body: decryptOptional(m.bodyEnc) ?? "",
      at: m.createdAt,
      status: m.status,
      autoReply: m.autoReply,
      sentByName: m.sentByName,
    })),
  };
}

/** Live = Meta Cloud credentials present in env; otherwise the inbox runs in sandbox (simulate only). */
export async function getWhatsAppInboxConfig(user: SessionClaims) {
  return { live: metaCloudConfigured(), settings: await whatsAppSettings(user.orgId) };
}
