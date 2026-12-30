/**
 * The provider-agnostic messaging contract — 12 (integrations.md golden rule).
 *
 * Application/domain code depends ONLY on `MessagingProvider`, never on a
 * concrete SDK. Swapping providers or going live is a config change (a different
 * adapter is resolved), never a code change (`FR-23`). A `MockProvider` is the
 * default so the whole app runs end-to-end with ZERO external accounts.
 */
import type { Channel } from "@prisma/client";

/** A single outbound message, already rendered and addressed (min PII, FR-15). */
export type OutboundMessage = {
  channel: Channel;
  /** The recipient address only — phone (E.164) or email. Never extra PII. */
  toAddress: string;
  /** The fully-rendered body. The only content that reaches the provider. */
  body: string;
  /**
   * Approved provider template id — a WhatsApp/Meta HSM or a TRAI DLT-registered
   * template id. REQUIRED for a LIVE WhatsApp/SMS send (FR-9); absent ⇒ sandbox
   * only.
   */
  providerTemplateId?: string | null;
  /**
   * WhatsApp template body parameters in Meta's {{1}}..{{n}} order, and the
   * approved template's language code (12 FR-32). Ignored by other channels.
   */
  templateParams?: string[];
  templateLanguage?: string | null;
  /** WhatsApp template header + dynamic URL button values (12 FR-39). Ignored by other channels. */
  templateHeader?: TemplateHeader | null;
  templateButtons?: { index: number; text: string }[];
  /** For correlation/logging metadata only — never sent as content. */
  templateKey?: string | null;
  /**
   * Files to attach (EMAIL only — e.g. the guest's bill PDF, 06 FR-8c). Channels
   * that cannot carry a file ignore this; the body still goes.
   */
  attachments?: OutboundAttachment[];
  /** EMAIL subject when the sender chose one (campaigns, 12 FR-34); else per template key. */
  subject?: string | null;
  /**
   * Personal one-click unsubscribe link for a MARKETING email (12 FR-36): put in
   * the List-Unsubscribe headers. The body already carries it in the footer.
   */
  unsubscribeUrl?: string | null;
};

export type OutboundAttachment = { filename: string; content: Buffer; contentType: string };

/** A WhatsApp template header at send time: text, a public media link, or a file to upload (the bill PDF). */
export type TemplateHeader =
  | { type: "text"; text: string }
  | { type: "image" | "video"; link: string }
  | { type: "document"; link: string; filename?: string | null }
  | { type: "document"; file: OutboundAttachment };

/** The outcome of a send attempt. Never throws to the caller — always a result. */
export type SendResult =
  | { ok: true; providerRef: string }
  | { ok: false; error: string };

/** The MessageLog.status values a provider can drive a message toward. */
export type DeliveryState = "SENT" | "DELIVERED" | "READ" | "FAILED";

export interface MessagingProvider {
  /** e.g. "mock:whatsapp", "meta_cloud:whatsapp". */
  readonly name: string;
  readonly channel: Channel;
  /** True only when live credentials AND provider approval are wired. */
  readonly isLive: boolean;

  /** Send a pre-approved template message (HSM/DLT). Used for transactional copy. */
  sendTemplate(message: OutboundMessage): Promise<SendResult>;
  /** Send a free-form session message (only valid inside an open session window). */
  sendSession(message: OutboundMessage): Promise<SendResult>;
  /** Verify an inbound delivery/opt-out webhook signature BEFORE trusting it. */
  verifyWebhook(params: { rawBody: string; signature: string; secret: string }): boolean;
  /** Best-effort poll of a message's current delivery state by provider ref. */
  deliveryStatus(providerRef: string): Promise<DeliveryState>;
}

/** The persisted config shape of a `MessagingAccount.config` (untrusted JSON). */
export type MessagingAccountConfig = {
  /** HMAC secret used to verify inbound webhooks from this provider. */
  webhookSecret?: string;
  /** Provider API base + credentials refs (never the secret bytes in the row). */
  apiKeyRef?: string;
  senderId?: string;
  fromAddress?: string;
};
