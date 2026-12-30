/**
 * Meta WhatsApp Cloud webhook payload → what the inbox needs (12 FR-27). Pure.
 * The payload is untrusted JSON (already signature-checked by the caller): every
 * field is read defensively; anything unexpected is skipped, never thrown on.
 * Media is turned into a short placeholder — files are never downloaded here.
 */
export type InboundWhatsApp = { from: string; id: string; at: Date; text: string; profileName: string | null };
export type WhatsAppStatus = { id: string; status: "SENT" | "DELIVERED" | "READ" | "FAILED" };
export type ParsedMetaWebhook = { messages: InboundWhatsApp[]; statuses: WhatsAppStatus[] };

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);

const MEDIA: Record<string, string> = { image: "[photo]", video: "[video]", audio: "[voice note]", document: "[document]", sticker: "[sticker]", location: "[location]", contacts: "[contact card]" };
const STATUS: Record<string, WhatsAppStatus["status"]> = { sent: "SENT", delivered: "DELIVERED", read: "READ", failed: "FAILED" };

function textOf(m: Obj): string | null {
  const type = str(m.type);
  if (!type || type === "reaction") return null;
  if (type === "text") return str(obj(m.text)?.body);
  if (type === "button") return str(obj(m.button)?.text);
  if (type === "interactive") {
    const i = obj(m.interactive);
    return str(obj(i?.button_reply)?.title) ?? str(obj(i?.list_reply)?.title);
  }
  const placeholder = MEDIA[type];
  if (placeholder) {
    const caption = str(obj(m[type])?.caption);
    return caption ? `${placeholder} ${caption}` : placeholder;
  }
  return "[message type not supported]";
}

export function parseMetaWebhook(body: unknown): ParsedMetaWebhook {
  const out: ParsedMetaWebhook = { messages: [], statuses: [] };
  for (const entry of arr(obj(body)?.entry)) {
    for (const change of arr(obj(entry)?.changes)) {
      const value = obj(obj(change)?.value);
      if (!value) continue;
      const names = new Map<string, string>();
      for (const c of arr(value.contacts)) {
        const co = obj(c);
        const wa = str(co?.wa_id);
        const name = str(obj(co?.profile)?.name);
        if (wa && name) names.set(wa, name);
      }
      for (const raw of arr(value.messages)) {
        const m = obj(raw);
        const from = str(m?.from);
        const id = str(m?.id);
        if (!m || !from || !id) continue;
        const text = textOf(m);
        if (text === null) continue;
        const ts = Number(str(m.timestamp) ?? NaN);
        out.messages.push({ from, id, at: Number.isFinite(ts) ? new Date(ts * 1000) : new Date(0), text, profileName: names.get(from) ?? null });
      }
      for (const raw of arr(value.statuses)) {
        const st = obj(raw);
        const id = str(st?.id);
        const status = STATUS[str(st?.status) ?? ""];
        if (id && status) out.statuses.push({ id, status });
      }
    }
  }
  return out;
}
