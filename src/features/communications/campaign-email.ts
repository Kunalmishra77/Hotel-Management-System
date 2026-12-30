/**
 * Mass email campaign fan-out — 12 FR-34/35/36. NOT a "use server" module: the
 * `launchCampaign` / `sendCampaignTest` actions call it after zod + authorize.
 *
 * Recipients → load guests in chunks → drop deleted / merged / no email /
 * opted-out → one email per address → plan the days under the daily cap →
 * enqueue (in small transactions) with the campaign subject and each guest's
 * personal unsubscribe link. Sending itself stays on the worker (FR-3).
 */
import type { SessionClaims } from "@/lib/auth/claims";
import { writeAudit } from "@/lib/audit";
import { decryptOptional } from "@/lib/crypto/encryption";
import type { ConsentStatus } from "@prisma/client";
import { segmentGuestIds } from "@/features/ai/queries";
import { isMarketingAllowed } from "./domain/consent";
import { nextAllowedSendTime } from "./domain/quiet-hours";
import { describePlan, planSendDays, sendTimesFromPlan } from "./domain/send-plan";
import { localEpochDay } from "./domain/tz";
import { buildRenderContext, renderAndEnqueue } from "./outbox";
import { commsDb, withCommsContext, type PropertyMerge } from "./internal";
import { unsubscribeFooter, unsubscribeUrl } from "./unsubscribe";

const CHUNK = 500;
const TX_BATCH = 50;
const TZ_DEFAULT = "Asia/Kolkata";

/** Daily marketing-email cap (FR-35). */
export function dailyEmailCap(): number {
  const n = Number(process.env.SES_DAILY_LIMIT ?? 2000);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 2000;
}

export type EmailAudience =
  | { kind: "SEGMENT"; segmentId: string }
  | { kind: "LIST"; guestIds: string[] }
  | { kind: "ALL_WITH_EMAIL"; stayedAtPropertyId: string | null };

async function audienceGuestIds(user: SessionClaims, audience: EmailAudience): Promise<string[]> {
  if (audience.kind === "SEGMENT") return segmentGuestIds(user, audience.segmentId);
  if (audience.kind === "LIST") return audience.guestIds;
  const rows = await commsDb().guest.findMany({
    where: {
      orgId: user.orgId,
      deletedAt: null,
      mergedIntoId: null,
      email: { not: null },
      ...(audience.stayedAtPropertyId ? { reservations: { some: { propertyId: audience.stayedAtPropertyId } } } : {}),
    },
    select: { id: true },
    orderBy: { createdAt: "asc" },
    take: 20_000,
  });
  return rows.map((r) => r.id);
}

type Recipient = { guestId: string; fullName: string; email: string };

/** Eligible recipients (consent, live record, one per address) + how many were skipped. */
async function eligibleRecipients(orgId: string, ids: string[]): Promise<{ recipients: Recipient[]; skipped: number }> {
  const unique = [...new Set(ids)];
  const seen = new Set<string>();
  const recipients: Recipient[] = [];
  for (let i = 0; i < unique.length; i += CHUNK) {
    const slice = unique.slice(i, i + CHUNK);
    const [guests, consents] = await Promise.all([
      commsDb().guest.findMany({
        where: { id: { in: slice }, orgId, deletedAt: null, mergedIntoId: null },
        select: { id: true, fullName: true, email: true },
      }),
      commsDb().communicationConsent.findMany({ where: { guestId: { in: slice }, channel: "EMAIL" }, select: { guestId: true, marketingStatus: true } }),
    ]);
    const status = new Map<string, ConsentStatus>(consents.map((c) => [c.guestId, c.marketingStatus]));
    const byId = new Map(guests.map((g) => [g.id, g]));
    for (const id of slice) {
      const g = byId.get(id);
      if (!g || !isMarketingAllowed("MARKETING", status.get(id))) continue; // FR-10
      const email = decryptOptional(g.email)?.trim();
      if (!email || !email.includes("@")) continue;
      const key = email.toLowerCase();
      if (seen.has(key)) continue; // duplicate guests sharing one address → one email
      seen.add(key);
      recipients.push({ guestId: g.id, fullName: g.fullName, email });
    }
  }
  return { recipients, skipped: unique.length - recipients.length };
}

/** Marketing emails already planned per local day, from today on (FR-35). */
async function plannedByDay(now: Date, tz: string): Promise<Record<number, number>> {
  const since = new Date(now.getTime() - 36 * 3_600_000); // covers "today" in any IST offset
  const rows = await commsDb().messageLog.findMany({
    where: {
      channel: "EMAIL",
      category: "MARKETING",
      status: { not: "FAILED" },
      OR: [{ scheduledFor: { gte: since } }, { scheduledFor: null, createdAt: { gte: since } }],
    },
    select: { scheduledFor: true, createdAt: true },
    take: 100_000,
  });
  const today = localEpochDay(now, tz);
  const used: Record<number, number> = {};
  for (const r of rows) {
    const day = localEpochDay(r.scheduledFor ?? r.createdAt, tz);
    if (day >= today) used[day] = (used[day] ?? 0) + 1;
  }
  return used;
}

export type LaunchEmailInput = {
  name: string | null;
  subject: string;
  templateKey: string;
  templateBody: string;
  audience: EmailAudience;
  property: PropertyMerge | null;
  couponId: string | null;
  couponCode: string | null;
};

export type LaunchEmailResult = { campaignId: string; enqueued: number; skipped: number; plan: string };

export async function launchEmailCampaignCore(user: SessionClaims, input: LaunchEmailInput, now = new Date()): Promise<LaunchEmailResult> {
  return withCommsContext(user, () => launchInContext(user, input, now));
}

async function launchInContext(user: SessionClaims, input: LaunchEmailInput, now: Date): Promise<LaunchEmailResult> {
  const ids = await audienceGuestIds(user, input.audience);
  const { recipients, skipped } = await eligibleRecipients(user.orgId, ids);
  const tz = input.property?.timezone ?? TZ_DEFAULT;
  const slots = planSendDays({ now, count: recipients.length, cap: dailyEmailCap(), usedByDay: await plannedByDay(now, tz), timeZone: tz });
  const times = sendTimesFromPlan(slots);
  const quiet = nextAllowedSendTime(now, { start: input.property?.quietHoursStart, end: input.property?.quietHoursEnd }, "MARKETING", tz);
  const todayAt = quiet.getTime() > now.getTime() ? quiet : null;
  // The body always ends with the unsubscribe footer (FR-36) unless the template already places the link.
  const body = /\{\{\s*unsubscribeUrl\s*\}\}/.test(input.templateBody) ? input.templateBody : input.templateBody + unsubscribeFooter("{{unsubscribeUrl}}");

  const propertyId = input.property?.id ?? null;
  const campaign = await commsDb().campaign.create({
    data: {
      orgId: user.orgId, templateKey: input.templateKey, channel: "EMAIL", name: input.name, subject: input.subject, propertyId,
      segmentRef: input.audience.kind === "SEGMENT" ? input.audience.segmentId : input.audience.kind,
      couponId: input.couponId, status: "SENT", approvedById: user.userId, scheduledAt: now,
      recipientCount: recipients.length, skippedCount: skipped,
    },
    select: { id: true },
  });

  for (let i = 0; i < recipients.length; i += TX_BATCH) {
    const batch = recipients.slice(i, i + TX_BATCH);
    await commsDb().$transaction(async (tx) => {
      for (const [j, r] of batch.entries()) {
        const url = unsubscribeUrl(r.guestId);
        const context = buildRenderContext({ fullName: r.fullName }, input.property, {}, { ...(input.couponCode ? { couponCode: input.couponCode } : {}), unsubscribeUrl: url });
        await renderAndEnqueue(tx, {
          propertyId, guestId: r.guestId, channel: "EMAIL", category: "MARKETING", templateKey: input.templateKey,
          toAddress: r.email, body, context, scheduledFor: times[i + j] ?? todayAt,
          campaignId: campaign.id, subject: input.subject, unsubscribeUrl: url,
        });
      }
    }, { timeout: 60_000 });
  }

  const plan = describePlan(slots, tz, now);
  await commsDb().$transaction((tx) =>
    writeAudit(tx, { action: "communication:template-manage", entityType: "Campaign", entityId: campaign.id, propertyId, after: { templateKey: input.templateKey, channel: "EMAIL", name: input.name, enqueued: recipients.length, skipped, plan } }),
  );
  return { campaignId: campaign.id, enqueued: recipients.length, skipped, plan };
}

/** One test email of the campaign to any address (FR-34) — no consent check, no campaign row. */
export async function sendCampaignTestCore(
  user: SessionClaims,
  input: { toEmail: string; subject: string; templateKey: string; templateBody: string; property: PropertyMerge | null },
): Promise<{ messageLogId: string; deadLettered: boolean }> {
  const body = /\{\{\s*unsubscribeUrl\s*\}\}/.test(input.templateBody) ? input.templateBody : input.templateBody + unsubscribeFooter("{{unsubscribeUrl}}");
  const context = buildRenderContext({ fullName: "Test Guest" }, input.property, {}, { couponCode: "TESTCODE", unsubscribeUrl: "(each guest gets a personal unsubscribe link here)" });
  return withCommsContext(user, () =>
    commsDb().$transaction(async (tx) => {
      const res = await renderAndEnqueue(tx, {
        propertyId: input.property?.id ?? null, guestId: null, channel: "EMAIL", category: "MARKETING", templateKey: input.templateKey,
        toAddress: input.toEmail, body, context, scheduledFor: null, subject: `[Test] ${input.subject}`,
      });
      return { messageLogId: res.id, deadLettered: res.deadLettered };
    }),
  );
}
