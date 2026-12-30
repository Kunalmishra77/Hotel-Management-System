import type { Metadata } from "next";
import { hasPermission } from "@/lib/permissions";
import { requirePermission } from "@/lib/auth/guard";
import { listAutomations, listMessageLog, listTemplates } from "@/features/communications/queries";
import { listCampaignReports } from "@/features/communications/campaign-queries";
import { listSegments } from "@/features/ai/queries";
import { CommunicationsScreen } from "@/features/communications/components/communications-screen";

export const metadata: Metadata = { title: "Communications" };

/** 12 T-22/T-23 — templates, automations, campaigns and the message log
 *  (`?tab=log` opens straight on the log — "what went to which guest"). */
export default async function CommunicationsPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { tab } = await searchParams;
  // Everyone who can send may view; management actions re-check server-side.
  const user = await requirePermission("communication:send");
  const propertyId = user.activePropertyId;

  const canManage = hasPermission(user, "communication:template-manage");
  const [templates, automations, campaigns, log, segments] = await Promise.all([
    listTemplates(user),
    listAutomations(user),
    listCampaignReports(user),
    // All-hotels (no active property) → log across every accessible property, so the
    // page is never empty; a focused property narrows it.
    listMessageLog(user, propertyId ? { propertyId, limit: 50 } : { limit: 50 }),
    // Segments target campaigns; only fetch for managers who can launch them.
    canManage ? listSegments(user) : Promise.resolve([]),
  ]);

  const templateKeys = [...new Set(templates.map((t) => t.key))];

  return (
    <CommunicationsScreen
      templates={templates}
      automations={automations}
      campaigns={campaigns}
      log={log}
      templateKeys={templateKeys}
      segments={segments}
      canManage={canManage}
      propertyId={propertyId}
      initialTab={tab === "log" || tab === "automations" || tab === "campaigns" ? tab : undefined}
    />
  );
}
