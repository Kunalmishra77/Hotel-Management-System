/**
 * WhatsApp auto-reply decision (12 FR-29/30). Pure: settings + the incoming text +
 * the clock → what to do. STOP / START are honoured even with auto-reply off.
 */

/** Typed or tapped: "Stop promotions" is Meta's standard marketing opt-out quick reply (FR-39). */
export const STOP_WORDS = new Set(["STOP", "UNSUBSCRIBE", "STOP PROMOTIONS"]);

export type WhatsAppSettingsValue = {
  enabled: boolean;
  /** "HH:mm", property-local. Close earlier than open = hours cross midnight. */
  officeOpen: string;
  officeClose: string;
  timezone: string;
  inHoursText: string;
  afterHoursText: string;
  cooldownHours: number;
};

export const DEFAULT_WHATSAPP_SETTINGS: WhatsAppSettingsValue = {
  enabled: false,
  officeOpen: "09:00",
  officeClose: "21:00",
  timezone: "Asia/Kolkata",
  inHoursText: "Thank you for contacting Woodpecker Apartments. Our team will reply shortly.",
  afterHoursText: "Thank you for contacting Woodpecker Apartments. Our office is open 9 AM to 9 PM; we will reply first thing in the morning. For anything urgent during your stay, please call reception.",
  cooldownHours: 12,
};

export type AutoReplyDecision = { kind: "reply"; body: string } | { kind: "stop" } | { kind: "start" } | { kind: "none" };

const STAFF_QUIET_MS = 30 * 60_000;
const DAY_MS = 24 * 3600_000;

function minutesOf(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}
function localMinutes(now: Date, tz: string): number {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const h = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
  const m = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  return h * 60 + m;
}
export function inOfficeHours(s: Pick<WhatsAppSettingsValue, "officeOpen" | "officeClose" | "timezone">, now: Date): boolean {
  const t = localMinutes(now, s.timezone);
  const open = minutesOf(s.officeOpen);
  const close = minutesOf(s.officeClose);
  return open <= close ? t >= open && t < close : t >= open || t < close;
}

export function decideAutoReply(input: {
  settings: WhatsAppSettingsValue;
  text: string;
  now: Date;
  lastAutoReplyAt: Date | null;
  lastStaffReplyAt: Date | null;
}): AutoReplyDecision {
  const word = input.text.trim().toUpperCase().replace(/\s+/g, " ");
  if (STOP_WORDS.has(word)) return { kind: "stop" };
  if (word === "START") return { kind: "start" };
  const s = input.settings;
  if (!s.enabled) return { kind: "none" };
  const now = input.now.getTime();
  if (input.lastStaffReplyAt && now - input.lastStaffReplyAt.getTime() < STAFF_QUIET_MS) return { kind: "none" };
  if (input.lastAutoReplyAt && now - input.lastAutoReplyAt.getTime() < s.cooldownHours * 3600_000) return { kind: "none" };
  const body = inOfficeHours(s, input.now) ? s.inHoursText : s.afterHoursText;
  return body.trim() ? { kind: "reply", body } : { kind: "none" };
}

/** Meta's customer-service window: free text only within 24 h of the guest's last message. */
export function sessionOpen(lastInboundAt: Date | null, now: Date): boolean {
  return !!lastInboundAt && now.getTime() - lastInboundAt.getTime() < DAY_MS;
}
