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
 * Approved TEMPLATE sends (messages outside the window, automations — FR-32): the
 * MessageTemplate's `providerTemplateId` is the Meta template name (optionally
 * `name:lang`), and the body parameters were captured at enqueue in {{1}}..{{n}}
 * order. Meta's error codes come back as staff-readable reasons.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { Channel } from "@prisma/client";
import { logger } from "@/lib/logger";
import { metaTemplateError, parseProviderTemplate } from "./meta-template";
import type { MessagingAccountConfig, MessagingProvider, OutboundMessage, SendResult } from "./types";

/** A header ready for the Cloud API — media by public link or by uploaded media id. */
export type MetaHeaderParam =
  | { type: "text"; text: string }
  | { type: "image" | "video"; link: string }
  | { type: "document"; link?: string; id?: string; filename?: string | null };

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

/** The `components` of a template send: header (12 FR-39), body (FR-32), dynamic URL buttons (FR-39). */
export function metaTemplateComponents(
  params: string[],
  header?: MetaHeaderParam | null,
  buttons?: { index: number; text: string }[],
): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  if (header) {
    const p =
      header.type === "text"
        ? { type: "text", text: header.text }
        : header.type === "document"
          ? { type: "document", document: { ...(header.id ? { id: header.id } : { link: header.link }), ...(header.filename ? { filename: header.filename } : {}) } }
          : { type: header.type, [header.type]: { link: header.link } };
    out.push({ type: "header", parameters: [p] });
  }
  if (params.length) out.push({ type: "body", parameters: params.map((text) => ({ type: "text", text })) });
  for (const b of buttons ?? []) {
    out.push({ type: "button", sub_type: "url", index: String(b.index), parameters: [{ type: "text", text: b.text }] });
  }
  return out;
}

/** Meta Cloud API body for an approved template (12 FR-32/39). */
export function metaTemplatePayload(
  to: string,
  name: string,
  language: string,
  params: string[],
  header?: MetaHeaderParam | null,
  buttons?: { index: number; text: string }[],
): Record<string, unknown> {
  const components = metaTemplateComponents(params, header, buttons);
  return {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: waNumber(to),
    type: "template",
    template: { name, language: { code: language }, ...(components.length ? { components } : {}) },
  };
}

/**
 * Upload a file (the bill PDF) to Meta's media store → media id for a document
 * header (12 FR-39). Media ids live 30 days on Meta; we upload per send.
 */
async function uploadMedia(file: { filename: string; content: Buffer; contentType: string }): Promise<{ id: string } | { error: string }> {
  const token = process.env.WHATSAPP_ACCESS_TOKEN;
  const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (!token || !phoneId) return { error: "WhatsApp not configured — set WHATSAPP_ACCESS_TOKEN and WHATSAPP_PHONE_NUMBER_ID." };
  try {
    const form = new FormData();
    form.append("messaging_product", "whatsapp");
    form.append("type", file.contentType);
    form.append("file", new Blob([new Uint8Array(file.content)], { type: file.contentType }), file.filename);
    const res = await fetch(`${GRAPH}/${encodeURIComponent(phoneId)}/media`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: form,
      signal: AbortSignal.timeout(30_000),
    });
    const json = (await res.json().catch(() => ({}))) as { id?: string; error?: { code?: number } };
    if (res.ok && json.id) return { id: json.id };
    logger.error("whatsapp.media_upload_failed", { http: res.status, code: json.error?.code ?? null });
    return { error: `Could not upload the bill PDF to WhatsApp (${json.error?.code ?? res.status}).` };
  } catch (e) {
    logger.error("whatsapp.media_upload_failed", { reason: e instanceof Error ? e.name : "unknown" });
    return { error: "Could not upload the bill PDF to WhatsApp (network)." };
  }
}

/** POST one message to the Cloud API. Logs Meta's error code only — never the address or text. */
async function postMessage(payload: Record<string, unknown>, kind: "session" | "template"): Promise<SendResult> {
  const token = process.env.WHATSAPP_ACCESS_TOKEN;
  const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (!token || !phoneId) return { ok: false, error: "WhatsApp not configured — set WHATSAPP_ACCESS_TOKEN and WHATSAPP_PHONE_NUMBER_ID." };
  try {
    const res = await fetch(`${GRAPH}/${encodeURIComponent(phoneId)}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000),
    });
    const json = (await res.json().catch(() => ({}))) as { messages?: { id?: string }[]; error?: { code?: number } };
    const id = json.messages?.[0]?.id;
    if (res.ok && id) return { ok: true, providerRef: id };
    logger.error("whatsapp.send_failed", { kind, http: res.status, code: json.error?.code ?? null });
    return { ok: false, error: metaTemplateError(json.error?.code) ?? `WhatsApp send failed (${json.error?.code ?? res.status}).` };
  } catch (e) {
    logger.error("whatsapp.send_failed", { kind, reason: e instanceof Error ? e.name : "unknown" });
    return { ok: false, error: "WhatsApp send failed (network)." };
  }
}

export function metaCloudWhatsAppProvider(_config: MessagingAccountConfig): MessagingProvider {
  const channel: Channel = "WHATSAPP";
  return {
    name: "meta_cloud:whatsapp",
    channel,
    isLive: true,
    sendSession: (message: OutboundMessage) =>
      postMessage(
        { messaging_product: "whatsapp", recipient_type: "individual", to: waNumber(message.toAddress), type: "text", text: { preview_url: false, body: message.body.slice(0, 4096) } },
        "session",
      ),
    async sendTemplate(message: OutboundMessage): Promise<SendResult> {
      if (!message.providerTemplateId) return { ok: false, error: "TEMPLATE_NOT_APPROVED" };
      const { name, language } = parseProviderTemplate(message.providerTemplateId, message.templateLanguage ?? "en");
      if (!name) return { ok: false, error: "WhatsApp template name is empty." };
      let header: MetaHeaderParam | null = null;
      const h = message.templateHeader;
      if (h && "file" in h) {
        const up = await uploadMedia(h.file);
        if ("error" in up) return { ok: false, error: up.error };
        header = { type: "document", id: up.id, filename: h.file.filename };
      } else if (h) {
        header = h;
      }
      return postMessage(metaTemplatePayload(message.toAddress, name, language, message.templateParams ?? [], header, message.templateButtons), "template");
    },
    verifyWebhook: ({ rawBody, signature }) => verifyMetaSignature(rawBody, signature, process.env.WHATSAPP_APP_SECRET ?? ""),
    async deliveryStatus() {
      return "SENT";
    },
  };
}
