import { describe, expect, it } from "vitest";
import { describePlan, planSendDays, sendTimesFromPlan } from "@/features/communications/domain/send-plan";
import { localEpochDay } from "@/features/communications/domain/tz";
import {
  isAllowedSnsCertUrl,
  isAllowedSubscribeUrl,
  parseSesEvent,
  parseSnsEnvelope,
  snsStringToSign,
} from "@/features/communications/domain/ses-notification";
import { sesMessageIdFromSmtpResponse } from "@/lib/messaging/ses";

const TZ = "Asia/Kolkata";
// 30 Dec 2026, 15:00 IST.
const NOW = new Date("2026-12-30T09:30:00Z");
const TODAY = localEpochDay(NOW, TZ);

describe("planSendDays (FR-35)", () => {
  it("sends everything today when under the cap", () => {
    const slots = planSendDays({ now: NOW, count: 500, cap: 2000, usedByDay: {}, timeZone: TZ });
    expect(slots).toEqual([{ epochDay: TODAY, sendAt: null, count: 500 }]);
  });

  it("rolls the overflow to 10:00 IST the next days", () => {
    const slots = planSendDays({ now: NOW, count: 4500, cap: 2000, usedByDay: {}, timeZone: TZ });
    expect(slots.map((s) => s.count)).toEqual([2000, 2000, 500]);
    expect(slots[1]!.sendAt!.toISOString()).toBe("2026-12-31T04:30:00.000Z");
    expect(slots[2]!.sendAt!.toISOString()).toBe("2027-01-01T04:30:00.000Z");
  });

  it("counts emails already planned by earlier campaigns", () => {
    const slots = planSendDays({ now: NOW, count: 300, cap: 2000, usedByDay: { [TODAY]: 1900, [TODAY + 1]: 2000 }, timeZone: TZ });
    expect(slots.map((s) => [s.epochDay - TODAY, s.count])).toEqual([[0, 100], [2, 200]]);
  });

  it("expands to one time per recipient and describes the plan", () => {
    const slots = planSendDays({ now: NOW, count: 2345, cap: 2000, usedByDay: {}, timeZone: TZ });
    const times = sendTimesFromPlan(slots);
    expect(times).toHaveLength(2345);
    expect(times[0]).toBeNull();
    expect(times[2000]).toEqual(slots[1]!.sendAt);
    expect(describePlan(slots, TZ, NOW)).toBe("today 2,000 · 31 Dec 345");
  });

  it("returns nothing for zero recipients", () => {
    expect(planSendDays({ now: NOW, count: 0, cap: 2000, usedByDay: {}, timeZone: TZ })).toEqual([]);
  });
});

const envelope = {
  Type: "Notification",
  MessageId: "m-1",
  TopicArn: "arn:aws:sns:ap-south-1:1:ses-events",
  Message: JSON.stringify({ notificationType: "Bounce", bounce: { bounceType: "Permanent" }, mail: { messageId: "ses-123" } }),
  Timestamp: "2026-12-30T10:00:00.000Z",
  SignatureVersion: "2",
  Signature: "sig",
  SigningCertURL: "https://sns.ap-south-1.amazonaws.com/SimpleNotificationService-abc.pem",
};

describe("SNS envelope (FR-37)", () => {
  it("parses and builds the exact string AWS signs", () => {
    const e = parseSnsEnvelope(JSON.stringify(envelope));
    expect(e).not.toBeNull();
    expect(snsStringToSign(e!)).toBe(
      `Message\n${envelope.Message}\nMessageId\nm-1\nTimestamp\n2026-12-30T10:00:00.000Z\nTopicArn\narn:aws:sns:ap-south-1:1:ses-events\nType\nNotification\n`,
    );
  });

  it("uses the subscription key set for SubscriptionConfirmation", () => {
    const e = parseSnsEnvelope(JSON.stringify({ ...envelope, Type: "SubscriptionConfirmation", SubscribeURL: "https://sns.ap-south-1.amazonaws.com/?Action=ConfirmSubscription", Token: "t" }));
    expect(snsStringToSign(e!)).toContain("SubscribeURL\nhttps://sns.ap-south-1.amazonaws.com/?Action=ConfirmSubscription\nTimestamp");
    expect(snsStringToSign(e!)).toContain("Token\nt\nTopicArn");
  });

  it("rejects malformed bodies", () => {
    expect(parseSnsEnvelope("not json")).toBeNull();
    expect(parseSnsEnvelope(JSON.stringify({ ...envelope, Type: "Other" }))).toBeNull();
    expect(parseSnsEnvelope(JSON.stringify({ ...envelope, Signature: undefined }))).toBeNull();
  });

  it("only trusts SNS-hosted certificate and subscribe URLs", () => {
    expect(isAllowedSnsCertUrl(envelope.SigningCertURL)).toBe(true);
    expect(isAllowedSnsCertUrl("http://sns.ap-south-1.amazonaws.com/x.pem")).toBe(false);
    expect(isAllowedSnsCertUrl("https://sns.ap-south-1.amazonaws.com.evil.com/x.pem")).toBe(false);
    expect(isAllowedSnsCertUrl("https://evil.com/sns.ap-south-1.amazonaws.com/x.pem")).toBe(false);
    expect(isAllowedSubscribeUrl("https://sns.us-east-1.amazonaws.com/?Action=ConfirmSubscription")).toBe(true);
    expect(isAllowedSubscribeUrl("https://example.com/")).toBe(false);
  });
});

describe("parseSesEvent (FR-37)", () => {
  it("reads bounces, complaints and deliveries", () => {
    expect(parseSesEvent(envelope.Message)).toEqual({ kind: "bounce", messageId: "ses-123", permanent: true });
    expect(parseSesEvent(JSON.stringify({ notificationType: "Bounce", bounce: { bounceType: "Transient" }, mail: { messageId: "a" } }))).toEqual({ kind: "bounce", messageId: "a", permanent: false });
    expect(parseSesEvent(JSON.stringify({ eventType: "Complaint", mail: { messageId: "b" } }))).toEqual({ kind: "complaint", messageId: "b" });
    expect(parseSesEvent(JSON.stringify({ notificationType: "Delivery", mail: { messageId: "c" } }))).toEqual({ kind: "delivery", messageId: "c" });
    expect(parseSesEvent(JSON.stringify({ eventType: "Open", mail: { messageId: "d" } }))).toEqual({ kind: "other" });
    expect(parseSesEvent("{}")).toEqual({ kind: "other" });
  });

  it("reads the SES message id from the SMTP reply", () => {
    expect(sesMessageIdFromSmtpResponse("250 Ok 0109019abc-def-000000")).toBe("0109019abc-def-000000");
    expect(sesMessageIdFromSmtpResponse("421 busy")).toBeNull();
    expect(sesMessageIdFromSmtpResponse(undefined)).toBeNull();
  });
});

import { pickMessagingAccount } from "@/lib/messaging";
import { unsubscribeHeaders } from "@/lib/messaging/ses";
import { guestIdFromUnsubscribeToken, unsubscribeFooter, unsubscribeToken } from "@/features/communications/unsubscribe";

describe("pickMessagingAccount (FR-33)", () => {
  const smtp = { provider: "smtp", mode: "live" };
  const sesLive = { provider: "ses", mode: "live" };
  const sesSandbox = { provider: "ses", mode: "sandbox" };

  it("sends marketing email through live SES, bills through SMTP", () => {
    expect(pickMessagingAccount([smtp, sesLive], "EMAIL", "MARKETING")).toBe(sesLive);
    expect(pickMessagingAccount([sesLive, smtp], "EMAIL", "AFTER_CHECKOUT")).toBe(smtp);
    expect(pickMessagingAccount([sesLive, smtp], "EMAIL", null)).toBe(smtp);
  });

  it("falls back when SES is not live or absent", () => {
    expect(pickMessagingAccount([smtp, sesSandbox], "EMAIL", "MARKETING")).toBe(smtp);
    expect(pickMessagingAccount([smtp], "EMAIL", "MARKETING")).toBe(smtp);
    expect(pickMessagingAccount([sesSandbox], "EMAIL", "MARKETING")).toBe(sesSandbox);
    expect(pickMessagingAccount([], "EMAIL", "MARKETING")).toBeNull();
  });

  it("leaves other channels alone (live first)", () => {
    const wa = { provider: "meta_cloud", mode: "live" };
    const waSandbox = { provider: "mock", mode: "sandbox" };
    expect(pickMessagingAccount([waSandbox, wa], "WHATSAPP", "MARKETING")).toBe(wa);
  });
});

describe("unsubscribe (FR-36)", () => {
  it("round-trips a token and rejects tampering", () => {
    const t = unsubscribeToken("clguest123abc");
    expect(guestIdFromUnsubscribeToken(t)).toBe("clguest123abc");
    expect(guestIdFromUnsubscribeToken(t.replace("clguest123abc", "clguest123abd"))).toBeNull();
    expect(guestIdFromUnsubscribeToken("clguest123abc.00000000000000000000000000000000")).toBeNull();
    expect(guestIdFromUnsubscribeToken("garbage")).toBeNull();
  });

  it("adds the one-click headers and footer", () => {
    expect(unsubscribeHeaders("https://x.io/unsubscribe/t")).toEqual({
      "List-Unsubscribe": "<https://x.io/unsubscribe/t>",
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    });
    expect(unsubscribeHeaders(null)).toEqual({});
    expect(unsubscribeFooter("https://x.io/u")).toContain("unsubscribe here: https://x.io/u");
  });
});
