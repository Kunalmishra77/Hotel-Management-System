import { verifyMetaSubscription } from "@/features/communications/whatsapp-webhook";
/**
 * WhatsApp inbox — pure parts (12 FR-27/29/30). Meta webhook payload → inbound
 * messages + statuses; the auto-reply decision (office hours, cooldown, STOP).
 */
import { describe, expect, it } from "vitest";
import { parseMetaWebhook } from "@/features/communications/domain/meta-webhook";
import { decideAutoReply, sessionOpen, DEFAULT_WHATSAPP_SETTINGS } from "@/features/communications/domain/auto-reply";

const payload = (value: unknown) => ({ object: "whatsapp_business_account", entry: [{ id: "1", changes: [{ field: "messages", value }] }] });

describe("parseMetaWebhook", () => {
  it("reads a text message with the sender's profile name", () => {
    const p = parseMetaWebhook(payload({
      contacts: [{ profile: { name: "Test Guest" }, wa_id: "919800000001" }],
      messages: [{ from: "919800000001", id: "wamid.A1", timestamp: "1767070000", type: "text", text: { body: "Is a room free tonight?" } }],
    }));
    expect(p.messages).toEqual([{ from: "919800000001", id: "wamid.A1", at: new Date(1767070000 * 1000), text: "Is a room free tonight?", profileName: "Test Guest" }]);
    expect(p.statuses).toEqual([]);
  });

  it("media and buttons become readable text, never a download", () => {
    const p = parseMetaWebhook(payload({
      messages: [
        { from: "91980", id: "w1", timestamp: "1", type: "image", image: { id: "m1", caption: "my ID" } },
        { from: "91980", id: "w2", timestamp: "2", type: "document", document: { id: "m2" } },
        { from: "91980", id: "w3", timestamp: "3", type: "button", button: { text: "Yes" } },
        { from: "91980", id: "w4", timestamp: "4", type: "interactive", interactive: { type: "button_reply", button_reply: { title: "Book" } } },
        { from: "91980", id: "w5", timestamp: "5", type: "location", location: { latitude: 1, longitude: 2 } },
      ],
    }));
    expect(p.messages.map((m) => m.text)).toEqual(["[photo] my ID", "[document]", "Yes", "Book", "[location]"]);
  });

  it("reads delivery statuses and skips reactions", () => {
    const p = parseMetaWebhook(payload({
      statuses: [{ id: "wamid.OUT1", status: "delivered", timestamp: "9" }, { id: "wamid.OUT2", status: "failed", timestamp: "9" }],
      messages: [{ from: "91980", id: "w9", timestamp: "1", type: "reaction", reaction: { emoji: "👍" } }],
    }));
    expect(p.statuses).toEqual([{ id: "wamid.OUT1", status: "DELIVERED" }, { id: "wamid.OUT2", status: "FAILED" }]);
    expect(p.messages).toEqual([]);
  });

  it("anything else is empty, not an error", () => {
    expect(parseMetaWebhook({ hello: 1 })).toEqual({ messages: [], statuses: [] });
    expect(parseMetaWebhook(null)).toEqual({ messages: [], statuses: [] });
  });
});

describe("decideAutoReply", () => {
  const s = { ...DEFAULT_WHATSAPP_SETTINGS, enabled: true, inHoursText: "IN", afterHoursText: "AFTER" };
  // 30 Dec 2026, 10:00 IST = 04:30 UTC; 23:00 IST = 17:30 UTC.
  const tenAm = new Date("2026-12-30T04:30:00Z");
  const elevenPm = new Date("2026-12-30T17:30:00Z");
  const base = { settings: s, lastAutoReplyAt: null, lastStaffReplyAt: null };

  it("in office hours → the in-hours text", () => {
    expect(decideAutoReply({ ...base, text: "hi", now: tenAm })).toEqual({ kind: "reply", body: "IN" });
  });
  it("after hours → the after-hours text", () => {
    expect(decideAutoReply({ ...base, text: "hi", now: elevenPm })).toEqual({ kind: "reply", body: "AFTER" });
  });
  it("at most one auto-reply per cooldown", () => {
    const r = decideAutoReply({ ...base, text: "hi again", now: tenAm, lastAutoReplyAt: new Date(tenAm.getTime() - 2 * 3600_000) });
    expect(r).toEqual({ kind: "none" });
    const later = decideAutoReply({ ...base, text: "hi", now: tenAm, lastAutoReplyAt: new Date(tenAm.getTime() - 13 * 3600_000) });
    expect(later.kind).toBe("reply");
  });
  it("no auto-reply while staff are talking (replied in the last 30 min)", () => {
    expect(decideAutoReply({ ...base, text: "ok", now: tenAm, lastStaffReplyAt: new Date(tenAm.getTime() - 10 * 60_000) })).toEqual({ kind: "none" });
  });
  it("off → no reply, but STOP / START still work", () => {
    const off = { ...base, settings: { ...s, enabled: false } };
    expect(decideAutoReply({ ...off, text: "hello", now: tenAm })).toEqual({ kind: "none" });
    expect(decideAutoReply({ ...off, text: " stop ", now: tenAm }).kind).toBe("stop");
    expect(decideAutoReply({ ...off, text: "UNSUBSCRIBE", now: tenAm }).kind).toBe("stop");
    expect(decideAutoReply({ ...off, text: "Start", now: tenAm }).kind).toBe("start");
    expect(decideAutoReply({ ...off, text: "please stop by at 5", now: tenAm }).kind).toBe("none");
  });
  it("office hours that cross midnight", () => {
    const night = { ...base, settings: { ...s, officeOpen: "20:00", officeClose: "02:00" } };
    expect(decideAutoReply({ ...night, text: "hi", now: elevenPm })).toEqual({ kind: "reply", body: "IN" });
    expect(decideAutoReply({ ...night, text: "hi", now: tenAm })).toEqual({ kind: "reply", body: "AFTER" });
  });
});

describe("sessionOpen (24-hour window)", () => {
  const now = new Date("2026-12-30T12:00:00Z");
  it("open within 24 h of the guest's last message, closed after or never", () => {
    expect(sessionOpen(new Date(now.getTime() - 23 * 3600_000), now)).toBe(true);
    expect(sessionOpen(new Date(now.getTime() - 25 * 3600_000), now)).toBe(false);
    expect(sessionOpen(null, now)).toBe(false);
  });
});

describe("Meta Cloud adapter helpers", async () => {
  const { createHmac } = await import("node:crypto");
  const { verifyMetaSignature, waNumber } = await import("@/lib/messaging/meta-cloud");
  it("verifies X-Hub-Signature-256 and rejects anything else", () => {
    const body = '{"object":"whatsapp_business_account"}';
    const sig = `sha256=${createHmac("sha256", "s3cret").update(body).digest("hex")}`;
    expect(verifyMetaSignature(body, sig, "s3cret")).toBe(true);
    expect(verifyMetaSignature(body + " ", sig, "s3cret")).toBe(false);
    expect(verifyMetaSignature(body, sig, "other")).toBe(false);
    expect(verifyMetaSignature(body, "", "s3cret")).toBe(false);
    expect(verifyMetaSignature(body, sig, "")).toBe(false);
  });
  it("formats numbers the way WhatsApp wants", () => {
    expect(waNumber("+91 98765-43210")).toBe("919876543210");
    expect(waNumber("9876543210")).toBe("919876543210");
    expect(waNumber("+44 7700 900123")).toBe("447700900123");
  });
});

describe("verifyMetaSubscription (FR-27 handshake)", () => {
  const q = (o: Record<string, string>) => new URLSearchParams(o);
  it("echoes the challenge when the token matches", () => {
    expect(verifyMetaSubscription(q({ "hub.mode": "subscribe", "hub.verify_token": "t0k", "hub.challenge": "123" }), { WHATSAPP_VERIFY_TOKEN: "t0k" } as unknown as NodeJS.ProcessEnv)).toBe("123");
  });
  it("refuses a wrong token, wrong mode, or no token configured", () => {
    expect(verifyMetaSubscription(q({ "hub.mode": "subscribe", "hub.verify_token": "x", "hub.challenge": "1" }), { WHATSAPP_VERIFY_TOKEN: "t0k" } as unknown as NodeJS.ProcessEnv)).toBeNull();
    expect(verifyMetaSubscription(q({ "hub.mode": "other", "hub.verify_token": "t0k", "hub.challenge": "1" }), { WHATSAPP_VERIFY_TOKEN: "t0k" } as unknown as NodeJS.ProcessEnv)).toBeNull();
    expect(verifyMetaSubscription(q({ "hub.mode": "subscribe", "hub.verify_token": "", "hub.challenge": "1" }), {} as unknown as NodeJS.ProcessEnv)).toBeNull();
  });
});
