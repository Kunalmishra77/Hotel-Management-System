/**
 * Amazon SNS envelope + SES event parsing — 12 FR-37. PURE.
 *
 * SES reports deliveries, bounces and spam complaints through an SNS topic that
 * POSTs to our webhook. Nothing in the body is trusted until the SNS signature is
 * verified (lib/messaging/sns.ts) — these helpers only parse, build the exact
 * string AWS signed, and vet the URLs we are willing to fetch.
 */

export type SnsEnvelope = {
  Type: "Notification" | "SubscriptionConfirmation" | "UnsubscribeConfirmation";
  MessageId: string;
  TopicArn: string;
  Message: string;
  Timestamp: string;
  SignatureVersion: string;
  Signature: string;
  SigningCertURL: string;
  Subject?: string;
  SubscribeURL?: string;
  Token?: string;
};

const TYPES = new Set(["Notification", "SubscriptionConfirmation", "UnsubscribeConfirmation"]);

/** Parse an SNS POST body. Null when it is not a well-formed SNS message. */
export function parseSnsEnvelope(rawBody: string): SnsEnvelope | null {
  let v: unknown;
  try {
    v = JSON.parse(rawBody);
  } catch {
    return null;
  }
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const str = (k: string) => (typeof o[k] === "string" ? (o[k] as string) : undefined);
  const type = str("Type");
  const required = ["MessageId", "TopicArn", "Message", "Timestamp", "SignatureVersion", "Signature", "SigningCertURL"];
  if (!type || !TYPES.has(type) || required.some((k) => !str(k))) return null;
  return {
    Type: type as SnsEnvelope["Type"],
    MessageId: str("MessageId")!,
    TopicArn: str("TopicArn")!,
    Message: str("Message")!,
    Timestamp: str("Timestamp")!,
    SignatureVersion: str("SignatureVersion")!,
    Signature: str("Signature")!,
    SigningCertURL: str("SigningCertURL")!,
    Subject: str("Subject"),
    SubscribeURL: str("SubscribeURL"),
    Token: str("Token"),
  };
}

/** The canonical "Key\nValue\n" string AWS signed (key order fixed by AWS). */
export function snsStringToSign(e: SnsEnvelope): string {
  const keys: (keyof SnsEnvelope)[] =
    e.Type === "Notification"
      ? ["Message", "MessageId", "Subject", "Timestamp", "TopicArn", "Type"]
      : ["Message", "MessageId", "SubscribeURL", "Timestamp", "Token", "TopicArn", "Type"];
  return keys
    .filter((k) => e[k] !== undefined)
    .map((k) => `${k}\n${e[k]}\n`)
    .join("");
}

function snsHostUrl(url: string): URL | null {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:") return null;
    if (!/^sns\.[a-z0-9-]+\.amazonaws\.com$/.test(u.hostname)) return null;
    return u;
  } catch {
    return null;
  }
}

/** Only fetch a signing certificate from SNS itself (never a URL an attacker chose). */
export function isAllowedSnsCertUrl(url: string): boolean {
  const u = snsHostUrl(url);
  return Boolean(u && u.pathname.endsWith(".pem"));
}

/** Only confirm a subscription against SNS itself. */
export function isAllowedSubscribeUrl(url: string): boolean {
  return snsHostUrl(url) !== null;
}

export type SesEvent =
  | { kind: "delivery"; messageId: string }
  | { kind: "bounce"; messageId: string; permanent: boolean }
  | { kind: "complaint"; messageId: string }
  | { kind: "other" };

/**
 * Read the SES event inside an SNS Notification's `Message`. Handles both SES
 * feedback notifications (`notificationType`) and configuration-set event
 * publishing (`eventType`).
 */
export function parseSesEvent(message: string): SesEvent {
  let v: unknown;
  try {
    v = JSON.parse(message);
  } catch {
    return { kind: "other" };
  }
  if (!v || typeof v !== "object") return { kind: "other" };
  const o = v as Record<string, unknown>;
  const type = String(o.notificationType ?? o.eventType ?? "");
  const mail = (o.mail ?? {}) as Record<string, unknown>;
  const messageId = typeof mail.messageId === "string" ? mail.messageId : "";
  if (!messageId) return { kind: "other" };
  if (type === "Delivery") return { kind: "delivery", messageId };
  if (type === "Complaint") return { kind: "complaint", messageId };
  if (type === "Bounce") {
    const bounce = (o.bounce ?? {}) as Record<string, unknown>;
    return { kind: "bounce", messageId, permanent: bounce.bounceType === "Permanent" };
  }
  return { kind: "other" };
}

