/**
 * Campaign report — 12 FR-37. Plain reads; the communications page authorizes.
 *
 * Per campaign: recipients, skipped, and how its messages stand now — waiting
 * (queued / scheduled for a later day), sent, delivered, failed, bounced, marked
 * as spam — plus how many of its recipients unsubscribed from email since.
 */
import { db } from "@/lib/db";
import type { SessionClaims } from "@/lib/auth/claims";

export type CampaignReport = {
  id: string;
  name: string | null;
  subject: string | null;
  templateKey: string;
  channel: string;
  createdAt: Date;
  recipients: number;
  skipped: number;
  waiting: number;
  scheduledLater: number;
  sent: number;
  delivered: number;
  failed: number;
  bounced: number;
  spam: number;
  unsubscribed: number;
};

export async function listCampaignReports(user: SessionClaims, limit = 20, now = new Date()): Promise<CampaignReport[]> {
  const campaigns = await db.unscoped().campaign.findMany({
    where: { orgId: user.orgId },
    orderBy: { createdAt: "desc" },
    take: Math.min(limit, 50),
  });
  if (campaigns.length === 0) return [];
  const ids = campaigns.map((c) => c.id);
  const [byStatus, later, problems] = await Promise.all([
    db.unscoped().messageLog.groupBy({ by: ["campaignId", "status"], where: { campaignId: { in: ids } }, _count: { _all: true } }),
    db.unscoped().messageLog.groupBy({ by: ["campaignId"], where: { campaignId: { in: ids }, status: "QUEUED", scheduledFor: { gt: now } }, _count: { _all: true } }),
    db.unscoped().messageLog.groupBy({ by: ["campaignId", "error"], where: { campaignId: { in: ids }, status: "FAILED" }, _count: { _all: true } }),
  ]);

  const reports: CampaignReport[] = [];
  for (const c of campaigns) {
    const count = (status: string) => byStatus.find((r) => r.campaignId === c.id && r.status === status)?._count._all ?? 0;
    const errs = problems.filter((p) => p.campaignId === c.id);
    const bounced = errs.filter((e) => e.error?.startsWith("Bounced")).reduce((n, e) => n + e._count._all, 0);
    const spam = errs.filter((e) => e.error?.startsWith("Marked as spam")).reduce((n, e) => n + e._count._all, 0);
    let unsubscribed = 0;
    if (c.channel === "EMAIL") {
      const guests = await db.unscoped().messageLog.findMany({ where: { campaignId: c.id, guestId: { not: null } }, select: { guestId: true }, take: 20_000 });
      const guestIds = guests.map((g) => g.guestId!).filter(Boolean);
      if (guestIds.length > 0) {
        unsubscribed = await db.unscoped().communicationConsent.count({
          where: { guestId: { in: guestIds }, channel: "EMAIL", marketingStatus: "OPTED_OUT", updatedAt: { gte: c.createdAt } },
        });
      }
    }
    reports.push({
      id: c.id, name: c.name, subject: c.subject, templateKey: c.templateKey, channel: c.channel, createdAt: c.createdAt,
      recipients: c.recipientCount || byStatus.filter((r) => r.campaignId === c.id).reduce((n, r) => n + r._count._all, 0),
      skipped: c.skippedCount,
      waiting: count("QUEUED"),
      scheduledLater: later.find((l) => l.campaignId === c.id)?._count._all ?? 0,
      sent: count("SENT"),
      delivered: count("DELIVERED") + count("READ"),
      failed: count("FAILED") - bounced - spam,
      bounced,
      spam,
      unsubscribed,
    });
  }
  return reports;
}
