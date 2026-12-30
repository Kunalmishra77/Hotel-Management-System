/** Zod boundary schemas for 12-communications (api-conventions.md). */
import { z } from "zod";
import type { WaLayout } from "./domain/wa-layout";

const channel = z.enum(["WHATSAPP", "EMAIL", "SMS"]);
const category = z.enum(["BEFORE_ARRIVAL", "DURING_STAY", "AFTER_CHECKOUT", "MARKETING"]);
const consentStatus = z.enum(["GRANTED", "OPTED_OUT"]);

/** A flat merge context — values are coerced to string at render time. */
const renderContext = z.record(z.union([z.string(), z.number(), z.null()])).optional();

export const manageTemplateSchema = z.object({
  id: z.string().min(1).optional(),
  key: z.string().min(1).max(80),
  channel,
  language: z.string().min(2).max(10).default("en"),
  body: z.string().min(1).max(4000),
  providerTemplateId: z.string().max(200).nullish(),
  isActive: z.boolean().optional(),
});
export type ManageTemplateInput = z.infer<typeof manageTemplateSchema>;

export const manageAutomationSchema = z
  .object({
    id: z.string().min(1).optional(),
    category,
    triggerEvent: z.string().min(1).max(80).nullish(),
    scheduleOffsetMinutes: z.number().int().min(-100_000).max(100_000).nullish(),
    templateKey: z.string().min(1).max(80),
    channel,
    audienceFilter: z.record(z.unknown()).nullish(),
    isActive: z.boolean().optional(),
  })
  .refine((v) => Boolean(v.triggerEvent) !== (v.scheduleOffsetMinutes !== null && v.scheduleOffsetMinutes !== undefined), {
    message: "Provide exactly one of triggerEvent or scheduleOffsetMinutes.",
    path: ["triggerEvent"],
  });
export type ManageAutomationInput = z.infer<typeof manageAutomationSchema>;

export const launchCampaignSchema = z
  .object({
    templateKey: z.string().min(1).max(80),
    channel,
    segmentRef: z.string().max(120).nullish(),
    /** Target an AI guest segment — the server resolves its cached membership. */
    segmentId: z.string().min(1).nullish(),
    couponId: z.string().min(1).nullish(),
    language: z.string().min(2).max(10).default("en"),
    /** Explicit recipient set (used when no segmentId is given). */
    recipientGuestIds: z.array(z.string().min(1)).max(10_000).default([]),
    propertyId: z.string().min(1).nullish(),
    /** Mass email (12 FR-34): campaign name + email subject. */
    name: z.string().trim().max(120).nullish(),
    subject: z.string().trim().max(150).nullish(),
    /** "ALL_WITH_EMAIL" targets every guest with an email (EMAIL only, FR-34). */
    audience: z.enum(["SEGMENT", "LIST", "ALL_WITH_EMAIL"]).nullish(),
    /** With ALL_WITH_EMAIL: only guests who stayed at `propertyId`. */
    stayedHereOnly: z.boolean().default(false),
  })
  // A segment, an explicit list, or (email) all guests must target the campaign.
  .refine((d) => Boolean(d.segmentId) || d.recipientGuestIds.length > 0 || d.audience === "ALL_WITH_EMAIL", {
    message: "Pick a segment or at least one recipient.",
    path: ["recipientGuestIds"],
  })
  .refine((d) => d.audience !== "ALL_WITH_EMAIL" || d.channel === "EMAIL", {
    message: "\"All guests\" is for email campaigns only.",
    path: ["audience"],
  });
export type LaunchCampaignInput = z.infer<typeof launchCampaignSchema>;

/** A test email of a campaign to one address (12 FR-34). */
export const sendCampaignTestSchema = z.object({
  templateKey: z.string().min(1).max(80),
  subject: z.string().trim().min(1).max(150),
  toEmail: z.string().trim().email().max(200),
  language: z.string().min(2).max(10).default("en"),
  propertyId: z.string().min(1).nullish(),
});

export const sendManualSchema = z.object({
  guestId: z.string().min(1),
  propertyId: z.string().min(1),
  templateKey: z.string().min(1).max(80),
  channel,
  language: z.string().min(2).max(10).default("en"),
  context: renderContext,
  /** EMAIL: attach this invoice PDF (06 FR-8c); WHATSAPP: the bill-PDF header (12 FR-39). */
  attachInvoiceId: z.string().min(1).optional(),
});
export type SendManualInput = z.infer<typeof sendManualSchema>;

export const setConsentSchema = z.object({
  guestId: z.string().min(1),
  channel,
  marketingStatus: consentStatus,
});
export type SetConsentInput = z.infer<typeof setConsentSchema>;

export const captureFeedbackSchema = z.object({
  guestId: z.string().min(1),
  propertyId: z.string().min(1),
  rating: z.number().int().min(1).max(5).nullish(),
  comment: z.string().max(4000).nullish(),
  source: z.string().max(60).default("post-checkout"),
});
export type CaptureFeedbackInput = z.infer<typeof captureFeedbackSchema>;

export const recordSentimentSchema = z.object({
  feedbackId: z.string().min(1),
  label: z.enum(["POSITIVE", "NEUTRAL", "NEGATIVE"]),
  score: z.number().min(-1).max(1),
});
export type RecordSentimentInput = z.infer<typeof recordSentimentSchema>;

// ===== WhatsApp inbox (12 FR-28..31, client 29 Dec 2026) =====
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM (24-hour)");

export const replyWhatsAppSchema = z.object({
  conversationId: z.string().min(1),
  body: z.string().trim().min(1, "Type a message").max(4000),
});
export const markWhatsAppReadSchema = z.object({ conversationId: z.string().min(1) });
export const saveWhatsAppSettingsSchema = z.object({
  enabled: z.boolean(),
  officeOpen: hhmm,
  officeClose: hhmm,
  inHoursText: z.string().trim().min(1).max(1000),
  afterHoursText: z.string().trim().min(1).max(1000),
  cooldownHours: z.coerce.number().int().min(1).max(72),
});
export const simulateInboundWhatsAppSchema = z.object({
  from: z.string().trim().regex(/^\+?\d[\d\s-]{7,16}$/, "Enter a phone number with country code"),
  text: z.string().trim().min(1).max(1000),
  name: z.string().trim().max(80).optional(),
});

/** 12 FR-32 — link a WhatsApp template to its Meta-approved name (null = unlink). */
export const linkWhatsAppTemplateSchema = z.object({
  templateId: z.string().min(1),
  providerTemplateId: z.string().trim().max(520).nullable(),
});

/** 12 FR-38 — WhatsApp header / footer / buttons. Meta's limits are checked by `layoutProblem`. */
const waText = z.string().trim().max(2000);
export const waHeaderSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("TEXT"), text: waText }),
  z.object({ kind: z.literal("IMAGE"), url: waText }),
  z.object({ kind: z.literal("VIDEO"), url: waText }),
  z.object({ kind: z.literal("DOCUMENT"), url: waText, filename: z.string().trim().max(120).nullish() }),
  z.object({ kind: z.literal("BILL_PDF") }),
]);
export const waButtonSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("QUICK_REPLY"), text: waText }),
  z.object({ kind: z.literal("URL"), text: waText, url: waText }),
  z.object({ kind: z.literal("PHONE"), text: waText, phone: z.string().trim().max(30) }),
]);
export const waLayoutSchema = z.object({
  header: waHeaderSchema.nullish(),
  footer: z.string().trim().max(200).nullish(),
  buttons: z.array(waButtonSchema).max(20).optional(),
}) satisfies z.ZodType<WaLayout>;

/** A stored `waLayout` (untrusted JSON) → layout, or null when absent/malformed. */
export function readWaLayout(json: unknown): WaLayout | null {
  if (json === null || json === undefined) return null;
  const r = waLayoutSchema.safeParse(json);
  return r.success ? r.data : null;
}

export const saveWhatsAppLayoutSchema = z.object({
  templateId: z.string().min(1),
  layout: waLayoutSchema.nullable(),
});
