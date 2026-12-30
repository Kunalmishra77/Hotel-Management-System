/**
 * Meta WhatsApp Cloud webhook — 12 FR-27 (client, 29 Dec 2026).
 *
 * Signature FIRST (X-Hub-Signature-256, HMAC of the raw body with
 * WHATSAPP_APP_SECRET) — no secret configured = every POST refused. Then each
 * inbound message is ingested once (deduped on the WhatsApp message id) and
 * each delivery status advances the inbox message + its MessageLog.
 */
import { db } from "@/lib/db";
import { DomainError, ErrorCode } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { verifyMetaSignature } from "@/lib/messaging/meta-cloud";
import { parseMetaWebhook } from "./domain/meta-webhook";
import { applyWhatsAppStatus, ingestInboundWhatsApp } from "./whatsapp-inbox";

const RANK: Record<string, number> = { QUEUED: 0, SENT: 1, DELIVERED: 2, READ: 3, FAILED: 4 };

/** GET subscription handshake: echo hub.challenge when the verify token matches. */
export function verifyMetaSubscription(params: URLSearchParams, env: NodeJS.ProcessEnv = process.env): string | null {
  const token = env.WHATSAPP_VERIFY_TOKEN;
  if (!token) return null;
  if (params.get("hub.mode") !== "subscribe" || params.get("hub.verify_token") !== token) return null;
  return params.get("hub.challenge");
}

export async function handleMetaWebhook(rawBody: string, signature: string): Promise<{ status: "applied" | "ignored"; messages: number; statuses: number }> {
  const secret = process.env.WHATSAPP_APP_SECRET ?? "";
  if (!secret || !verifyMetaSignature(rawBody, signature, secret)) {
    throw new DomainError(ErrorCode.WEBHOOK_SIGNATURE_INVALID, "Bad webhook signature");
  }
  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    throw new DomainError(ErrorCode.VALIDATION_FAILED, "Malformed webhook body");
  }
  const parsed = parseMetaWebhook(body);
  if (parsed.messages.length === 0 && parsed.statuses.length === 0) return { status: "ignored", messages: 0, statuses: 0 };

  // One business number serves the whole org (single-org deployment).
  const account = await db.unscoped().messagingAccount.findFirst({ where: { channel: "WHATSAPP", provider: "meta_cloud" }, select: { orgId: true } });
  const orgId = account?.orgId ?? (await db.unscoped().organization.findFirst({ select: { id: true }, orderBy: { createdAt: "asc" } }))?.id;
  if (!orgId) return { status: "ignored", messages: 0, statuses: 0 };

  let stored = 0;
  for (const m of parsed.messages) {
    if ((await ingestInboundWhatsApp(orgId, m)) === "stored") stored += 1;
  }
  for (const s of parsed.statuses) {
    await applyWhatsAppStatus(s.id, s.status);
    const log = await db.unscoped().messageLog.findFirst({ where: { providerRef: s.id }, select: { id: true, status: true } });
    // Statuses can arrive out of order — only move forward (FAILED always wins).
    if (log && (RANK[s.status] ?? 0) > (RANK[log.status] ?? 0)) {
      await db.unscoped().messageLog.update({ where: { id: log.id }, data: { status: s.status } });
    }
  }
  logger.info("whatsapp.webhook", { messages: parsed.messages.length, stored, statuses: parsed.statuses.length });
  return { status: "applied", messages: stored, statuses: parsed.statuses.length };
}
