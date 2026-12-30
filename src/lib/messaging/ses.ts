/**
 * Amazon SES email adapter — 12 FR-33/36 (ADR 0011).
 *
 * Marketing (mass) email goes through SES's SMTP interface in the India region,
 * using nodemailer (ADR 0009) — no AWS SDK. Transactional email (bills,
 * confirmations) stays on the SMTP adapter; dispatch picks this one only for
 * MARKETING messages.
 *
 * Env only (security.md): SES_SMTP_USER, SES_SMTP_PASS (the SES *SMTP*
 * credentials, not the AWS console login), SES_FROM (e.g.
 * "Woodpecker Apartments <stay@woodpecker4me.com>" — a verified identity),
 * optional SES_SMTP_HOST (default email-smtp.ap-south-1.amazonaws.com) and
 * SES_CONFIGURATION_SET (routes bounce/complaint/delivery events to SNS).
 *
 * One pooled connection is reused across a worker batch — opening a TLS session
 * per email would make a 100-email batch crawl. Missing env → a failed (never
 * thrown) result so the worker's retry/dead-letter path stays in control.
 */
import type { Channel } from "@prisma/client";
import type { Transporter } from "nodemailer";
import { logger } from "@/lib/logger";
import type { MessagingAccountConfig, MessagingProvider, OutboundMessage, SendResult } from "./types";
import { emailSubject } from "./subjects";

type SesEnv = { host: string; user: string; pass: string; from: string; configurationSet: string | null };

function readSesEnv(): SesEnv | null {
  const user = process.env.SES_SMTP_USER;
  const pass = process.env.SES_SMTP_PASS;
  const from = process.env.SES_FROM;
  if (!user || !pass || !from) return null;
  return {
    host: process.env.SES_SMTP_HOST || "email-smtp.ap-south-1.amazonaws.com",
    user,
    pass,
    from,
    configurationSet: process.env.SES_CONFIGURATION_SET || null,
  };
}

/** SES returns "250 Ok <message-id>" over SMTP; that id is what SNS reports later. */
export function sesMessageIdFromSmtpResponse(response: string | undefined): string | null {
  const m = /^250\s+Ok\s+(\S+)/i.exec(response ?? "");
  return m?.[1] ?? null;
}

/** The List-Unsubscribe headers Gmail/Yahoo require of bulk senders (RFC 8058). */
export function unsubscribeHeaders(url: string | null | undefined): Record<string, string> {
  if (!url) return {};
  return { "List-Unsubscribe": `<${url}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" };
}

let pooled: { key: string; transport: Transporter } | null = null;

async function transportFor(env: SesEnv): Promise<Transporter> {
  const key = `${env.host}|${env.user}`;
  if (pooled?.key === key) return pooled.transport;
  const nodemailer = await import("nodemailer");
  const transport = nodemailer.createTransport({
    host: env.host,
    port: 587,
    secure: false,
    requireTLS: true,
    pool: true,
    maxConnections: 2,
    // SES default sending rate is 14/s in production; stay well under it.
    rateLimit: 10,
    rateDelta: 1000,
    auth: { user: env.user, pass: env.pass },
  });
  pooled?.transport.close();
  pooled = { key, transport };
  return transport;
}

export function sesEmailProvider(_config: MessagingAccountConfig): MessagingProvider {
  const channel: Channel = "EMAIL";

  const send = async (message: OutboundMessage): Promise<SendResult> => {
    const env = readSesEnv();
    if (!env) return { ok: false, error: "Amazon SES not configured — set SES_SMTP_USER/SES_SMTP_PASS/SES_FROM." };
    try {
      const transport = await transportFor(env);
      const info = await transport.sendMail({
        from: env.from,
        to: message.toAddress,
        subject: message.subject || emailSubject(message.templateKey),
        text: message.body,
        headers: {
          ...unsubscribeHeaders(message.unsubscribeUrl),
          ...(env.configurationSet ? { "X-SES-CONFIGURATION-SET": env.configurationSet } : {}),
        },
      });
      const sesId = sesMessageIdFromSmtpResponse(info.response);
      return { ok: true, providerRef: sesId ?? info.messageId ?? `ses-${Date.now()}` };
    } catch (e) {
      // SES errors are about the account (sandbox, quota, unverified sender) — log
      // the reason, never the address or credentials.
      const reason = e instanceof Error ? e.message : "unknown";
      logger.error("ses.send_failed", { reason });
      if (/not verified/i.test(reason)) return { ok: false, error: "SES: address not verified (account still in the SES sandbox, or sender not verified)." };
      if (/daily|quota|throttl|rate/i.test(reason)) return { ok: false, error: "SES: sending limit reached — will retry." };
      return { ok: false, error: "SES send failed." };
    }
  };

  return {
    name: "ses:email",
    channel,
    isLive: true,
    sendTemplate: send,
    sendSession: send,
    // Inbound SES events come via SNS and are verified in lib/messaging/sns.ts.
    verifyWebhook: () => false,
    async deliveryStatus() {
      return "SENT";
    },
  };
}
