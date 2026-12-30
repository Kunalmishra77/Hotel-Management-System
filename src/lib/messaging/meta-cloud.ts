/**
 * Meta WhatsApp Cloud API adapter — 12 FR-26 (client, 29 Dec 2026).
 *
 * Behind the same `MessagingProvider` interface as every other channel, so going
 * live is a config change. Credentials from ENV only (security.md):
 *   WHATSAPP_ACCESS_TOKEN     — a System User permanent token (whatsapp_business_messaging)
 *   WHATSAPP_PHONE_NUMBER_ID  — the business number's id in WhatsApp Manager
 *   WHATSAPP_APP_SECRET       — the Meta app secret (webhook X-Hub-Signature-256)
 *   WHATSAPP_VERIFY_TOKEN     — any string, typed into Meta's webhook setup too
 *
 * What it sends: free-text SESSION messages (inbox replies, auto-replies) — Meta
 * allows these only inside the 24-hour window, which the inbox checks first.
 * Approved TEMPLATE sends (messages outside the window, automations) need each
 * template's variables mapped to Meta's numbered parameters; until that is set up
 * per approved template, a template send fails honestly (never silently).
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { Channel } from "@prisma/client";
import { logger } from "@/lib/logger";
import type { MessagingAccountConfig, MessagingProvider, OutboundMessage, SendResult } from "./types";

const GRAPH = "https://graph.facebook.com/v21.0";

/** WhatsApp wants digits with the country code: "+91 98765-43210" / "9876543210" → "919876543210". */
export function waNumber(address: string): string {
  const d = address.replace(/\D/g, "");
  return d.length === 10 ? `91${d}` : d.replace(/^0+/, "");
}

/** X-Hub-Signature-256 = "sha256=" + HMAC-SHA256(app secret, raw body), constant-time compare. */
export function verifyMetaSignature(rawBody: string, header: string, appSecret: string): boolean {
  if (!appSecret || !header.startsWith("sha256=")) return false;
  const expected = Buffer.from(createHmac("sha256", appSecret).update(rawBody, "utf8").digest("hex"));
  const given = Buffer.from(header.slice(7));
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export function metaCloudConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return !!(env.WHATSAPP_ACCESS_TOKEN && env.WHATSAPP_PHONE_NUMBER_ID && env.WHATSAPP_APP_SECRET);
}

export function metaCloudWhatsAppProvider(_config: MessagingAccountConfig): MessagingProvider {
  const channel: Channel = "WHATSAPP";

  const sendSession = async (message: OutboundMessage): Promise<SendResult> => {
    const token = process.env.WHATSAPP_ACCESS_TOKEN;
    const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
    if (!token || !phoneId) return { ok: false, error: "WhatsApp not configured — set WHATSAPP_ACCESS_TOKEN and WHATSAPP_PHONE_NUMBER_ID." };
    try {
      const res = await fetch(`${GRAPH}/${encodeURIComponent(phoneId)}/messages`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          recipient_type: "individual",
          to: waNumber(message.toAddress),
          type: "text",
          text: { preview_url: false, body: message.body.slice(0, 4096) },
        }),
        signal: AbortSignal.timeout(15_000),
      });
      const json = (await res.json().catch(() => ({}))) as { messages?: { id?: string }[]; error?: { code?: number; message?: string } };
      const id = json.messages?.[0]?.id;
      if (res.ok && id) return { ok: true, providerRef: id };
      // Meta error codes only (no address / body in the log).
      logger.error("whatsapp.send_failed", { http: res.status, code: json.error?.code ?? null });
      if (json.error?.code === 131047) return { ok: false, error: "WhatsApp 24-hour window closed — only an approved template can be sent now." };
      return { ok: false, error: `WhatsApp send failed (${json.error?.code ?? res.status}).` };
    } catch (e) {
      logger.error("whatsapp.send_failed", { reason: e instanceof Error ? e.name : "unknown" });
      return { ok: false, error: "WhatsApp send failed (network)." };
    }
  };

  return {
    name: "meta_cloud:whatsapp",
    channel,
    isLive: true,
    sendSession,
    async sendTemplate() {
      return { ok: false, error: "WhatsApp template sending isn't set up yet — map the approved template's variables first." };
    },
    verifyWebhook: ({ rawBody, signature }) => verifyMetaSignature(rawBody, signature, process.env.WHATSAPP_APP_SECRET ?? ""),
    async deliveryStatus() {
      return "SENT";
    },
  };
}
