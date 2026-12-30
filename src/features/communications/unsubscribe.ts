/**
 * Email unsubscribe — 12 FR-36. NOT a "use server" module: used by the campaign
 * launch (to build each guest's link), the public /unsubscribe page and the
 * one-click POST endpoint, and the SES bounce/complaint webhook.
 *
 * The token is `<guestId>.<keyed HMAC>` — unguessable, carries no PII, and never
 * expires (an old email's link must still work, as the law and Gmail expect).
 */
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { runWithSystemContext } from "@/lib/context";
import { emitEvent } from "@/lib/events";
import { writeAudit } from "@/lib/audit";
import { keyedHash, safeEqual } from "@/lib/crypto/encryption";

const sig = (guestId: string) => keyedHash(`unsubscribe:email:${guestId}`).slice(0, 32);

export function unsubscribeToken(guestId: string): string {
  return `${guestId}.${sig(guestId)}`;
}

/** The guest id a token was issued for, or null when it is not one of ours. */
export function guestIdFromUnsubscribeToken(token: string): string | null {
  const m = /^([A-Za-z0-9_-]{3,64})\.([a-f0-9]{32})$/.exec(token);
  if (!m) return null;
  return safeEqual(m[2]!, sig(m[1]!)) ? m[1]! : null;
}

export function unsubscribeUrl(guestId: string): string {
  const base = (process.env.APP_URL ?? process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000").replace(/\/$/, "");
  return `${base}/unsubscribe/${unsubscribeToken(guestId)}`;
}

/** The footer every marketing email carries (FR-36). */
export function unsubscribeFooter(url: string): string {
  return `\n\n—\nYou are receiving this because you stayed with Woodpecker Apartments & Suites.\nTo stop these emails, unsubscribe here: ${url}\n(Booking and bill emails are not affected.)`;
}

type Tx = Prisma.TransactionClient;

/** Set a guest's EMAIL marketing consent to OPTED_OUT inside `tx`, with event + audit. */
export async function optOutEmailInTx(tx: Tx, orgId: string, guestId: string, source: string): Promise<boolean> {
  const current = await tx.communicationConsent.findUnique({ where: { guestId_channel: { guestId, channel: "EMAIL" } }, select: { marketingStatus: true } });
  if (current?.marketingStatus === "OPTED_OUT") return false;
  await tx.communicationConsent.upsert({
    where: { guestId_channel: { guestId, channel: "EMAIL" } },
    create: { guestId, channel: "EMAIL", marketingStatus: "OPTED_OUT" },
    update: { marketingStatus: "OPTED_OUT" },
  });
  await emitEvent(tx, { type: "ConsentChanged", aggregateId: guestId, payload: { channel: "EMAIL", marketingStatus: "OPTED_OUT", source } });
  await writeAudit(tx, { action: "communication:send", entityType: "CommunicationConsent", entityId: `${guestId}:EMAIL`, orgId, after: { marketingStatus: "OPTED_OUT", channel: "EMAIL", source } });
  return true;
}

export type UnsubscribeOutcome = "unsubscribed" | "already" | "invalid";

/** Public unsubscribe (link click confirm or one-click POST). */
export async function unsubscribeByToken(token: string): Promise<UnsubscribeOutcome> {
  const guestId = guestIdFromUnsubscribeToken(token);
  if (!guestId) return "invalid";
  const guest = await db.unscoped().guest.findUnique({ where: { id: guestId }, select: { orgId: true } });
  if (!guest) return "invalid";
  const changed = await runWithSystemContext(guest.orgId, () =>
    db.unscoped().$transaction((tx) => optOutEmailInTx(tx, guest.orgId, guestId, "email-unsubscribe-link")),
  );
  return changed ? "unsubscribed" : "already";
}
