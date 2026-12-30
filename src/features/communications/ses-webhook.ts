/**
 * Amazon SES events via SNS — 12 FR-37. NOT a "use server" module.
 *
 * Verify the SNS signature FIRST (nothing in the body is trusted before that),
 * then: confirm a subscription (SNS host only), or apply a SES delivery / bounce /
 * complaint to the MessageLog it refers to (matched by the SES message id stored
 * as providerRef). A permanent bounce or a spam complaint also opts the guest out
 * of marketing email, so we never mail that address again (SES suspends senders
 * with high bounce/complaint rates). Duplicates are harmless (idempotent writes).
 */
import { db } from "@/lib/db";
import { runWithSystemContext } from "@/lib/context";
import { writeAudit } from "@/lib/audit";
import { DomainError, ErrorCode } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { verifySnsSignature } from "@/lib/messaging/sns";
import {
  isAllowedSnsCertUrl,
  isAllowedSubscribeUrl,
  parseSesEvent,
  parseSnsEnvelope,
  snsStringToSign,
} from "./domain/ses-notification";
import { optOutEmailInTx } from "./unsubscribe";

export type SesWebhookOutcome = "confirmed" | "applied" | "ignored";

const RANK: Record<string, number> = { QUEUED: 0, SENT: 1, DELIVERED: 2, READ: 3, FAILED: 4 };

export async function handleSesWebhook(rawBody: string): Promise<SesWebhookOutcome> {
  const env = parseSnsEnvelope(rawBody);
  const invalid = () => new DomainError(ErrorCode.WEBHOOK_SIGNATURE_INVALID, "Invalid SNS signature");
  if (!env || !isAllowedSnsCertUrl(env.SigningCertURL)) throw invalid();
  const ok = await verifySnsSignature({
    stringToSign: snsStringToSign(env),
    signatureB64: env.Signature,
    signatureVersion: env.SignatureVersion,
    certUrl: env.SigningCertURL,
  });
  if (!ok) throw invalid();

  if (env.Type === "SubscriptionConfirmation") {
    if (!env.SubscribeURL || !isAllowedSubscribeUrl(env.SubscribeURL)) return "ignored";
    const res = await fetch(env.SubscribeURL, { signal: AbortSignal.timeout(10_000) });
    logger.info("ses.sns_subscription_confirmed", { ok: res.ok, topic: env.TopicArn });
    return "confirmed";
  }
  if (env.Type !== "Notification") return "ignored";

  const event = parseSesEvent(env.Message);
  if (event.kind === "other") return "ignored";

  const log = await db.unscoped().messageLog.findFirst({
    where: { providerRef: event.messageId, channel: "EMAIL" },
    select: { id: true, status: true, guestId: true, propertyId: true, triggeredByEvent: true },
  });
  if (!log) return "ignored";
  const orgEvent = log.triggeredByEvent
    ? await db.unscoped().domainEvent.findUnique({ where: { id: log.triggeredByEvent }, select: { orgId: true } })
    : null;
  if (!orgEvent) return "ignored";
  const orgId = orgEvent.orgId;

  await runWithSystemContext(orgId, () =>
    db.unscoped().$transaction(async (tx) => {
      if (event.kind === "delivery") {
        if ((RANK[log.status] ?? 0) < RANK.DELIVERED!) {
          await tx.messageLog.update({ where: { id: log.id }, data: { status: "DELIVERED" } });
        }
        return;
      }
      if (event.kind === "bounce" && !event.permanent) return; // soft bounce: SES retries itself
      const error = event.kind === "complaint" ? "Marked as spam by the guest" : "Bounced — the email address does not exist";
      await tx.messageLog.update({ where: { id: log.id }, data: { status: "FAILED", error } });
      await writeAudit(tx, { action: "communication:send", entityType: "MessageLog", entityId: log.id, propertyId: log.propertyId, orgId, after: { status: "FAILED", error } });
      if (log.guestId) await optOutEmailInTx(tx, orgId, log.guestId, event.kind === "complaint" ? "ses-complaint" : "ses-bounce");
    }),
  );
  return "applied";
}
