import type { Metadata } from "next";
import { hasPermission } from "@/lib/permissions";
import { requirePermission } from "@/lib/auth/guard";
import { getWhatsAppInboxConfig, getWhatsAppThread, listWhatsAppConversations } from "@/features/communications/whatsapp-queries";
import { WhatsAppInboxScreen } from "@/features/communications/components/whatsapp-inbox-screen";

export const metadata: Metadata = { title: "WhatsApp inbox" };
export const dynamic = "force-dynamic";

/** 12 FR-28..31 — two-way WhatsApp inbox + auto-reply settings (`?c=<conversationId>` opens a chat). */
export default async function WhatsAppInboxPage({ searchParams }: { searchParams: Promise<{ c?: string }> }) {
  const { c } = await searchParams;
  const user = await requirePermission("communication:send");
  const canManage = hasPermission(user, "communication:template-manage");
  const [conversations, thread, config] = await Promise.all([
    listWhatsAppConversations(user),
    c ? getWhatsAppThread(user, c) : Promise.resolve(null),
    getWhatsAppInboxConfig(user),
  ]);
  return (
    <WhatsAppInboxScreen
      conversations={conversations}
      thread={thread}
      live={config.live}
      settings={config.settings}
      canManage={canManage}
    />
  );
}
