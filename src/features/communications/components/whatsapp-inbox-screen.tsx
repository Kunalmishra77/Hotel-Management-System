"use client";
/**
 * WhatsApp inbox — 12 FR-28 (client, 29 Dec 2026). Chat list + thread + reply.
 * Phone: the list, or the open chat with a back link. Laptop: side by side.
 * Refreshes every 15 s while open so new guest messages appear without a reload.
 */
import { useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Bot, Check, CheckCheck, Clock, MessageCircle, Settings2, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { Textarea } from "@/components/ui/textarea";
import { markWhatsAppRead, replyWhatsApp } from "../whatsapp-actions";
import type { ConversationRow, ThreadMessage } from "../whatsapp-queries";
import type { WhatsAppSettingsValue } from "../domain/auto-reply";
import { WhatsAppSettingsCard } from "./whatsapp-settings-card";

const time = (d: Date) => new Date(d).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" });

function StatusTick({ status }: { status: string }) {
  if (status === "READ") return <CheckCheck className="size-3.5 text-sky-500" aria-label="Read" />;
  if (status === "DELIVERED") return <CheckCheck className="size-3.5" aria-label="Delivered" />;
  if (status === "SENT") return <Check className="size-3.5" aria-label="Sent" />;
  if (status === "FAILED") return <TriangleAlert className="size-3.5 text-red-600" aria-label="Not sent" />;
  return <Clock className="size-3.5" aria-label="Sending" />;
}

export function WhatsAppInboxScreen(props: {
  conversations: ConversationRow[];
  thread: { conversation: ConversationRow; messages: ThreadMessage[] } | null;
  live: boolean;
  settings: WhatsAppSettingsValue;
  canManage: boolean;
}) {
  const router = useRouter();
  const [showSettings, setShowSettings] = useState(false);
  const openId = props.thread?.conversation.id ?? null;

  useEffect(() => {
    const t = setInterval(() => router.refresh(), 15_000);
    return () => clearInterval(t);
  }, [router]);

  return (
    <div className="mx-auto w-full max-w-[1400px] space-y-4 p-4">
      <PageHeader
        title="WhatsApp inbox"
        description={props.live ? "Guest messages to the hotel WhatsApp number. Replies go from the same number." : "Sandbox: WhatsApp is not connected yet. Use “Try a test message” to see how it works."}
        actions={
          <>
            <Button asChild variant="outline" size="sm"><Link href="/communications">Communications</Link></Button>
            {props.canManage ? (
              <Button variant="outline" size="sm" onClick={() => setShowSettings((s) => !s)} aria-expanded={showSettings}>
                <Settings2 className="size-4" aria-hidden /> Auto-reply
              </Button>
            ) : null}
          </>
        }
      />

      {props.canManage && showSettings ? <WhatsAppSettingsCard settings={props.settings} live={props.live} /> : null}

      <div className="grid gap-4 lg:grid-cols-[360px_1fr]">
        <Card className={`overflow-hidden p-0 ${openId ? "hidden lg:block" : ""}`} data-testid="wa-conversations">
          {props.conversations.length === 0 ? (
            <div className="space-y-2 p-6 text-center text-sm text-muted-foreground">
              <MessageCircle className="mx-auto size-8" aria-hidden />
              <p>No WhatsApp messages yet. When a guest writes to the hotel number, the chat appears here.</p>
            </div>
          ) : (
            <ul className="divide-y">
              {props.conversations.map((c) => (
                <li key={c.id}>
                  <Link
                    href={`/communications/whatsapp?c=${c.id}`}
                    className={`flex min-h-16 flex-col gap-0.5 px-4 py-3 hover:bg-muted ${c.id === openId ? "bg-muted" : ""}`}
                  >
                    <span className="flex items-center justify-between gap-2">
                      <span className="truncate font-medium">{c.name}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">{time(c.lastMessageAt)}</span>
                    </span>
                    <span className="flex items-center justify-between gap-2 text-sm text-muted-foreground">
                      <span className="truncate">{c.preview || " "}</span>
                      {c.unreadCount > 0 ? (
                        <span className="shrink-0 rounded-full bg-emerald-600 px-2 text-xs font-semibold text-white">{c.unreadCount}</span>
                      ) : null}
                    </span>
                    {c.propertyName ? <span className="text-xs text-muted-foreground">{c.propertyName}</span> : null}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>

        {props.thread ? (
          <Thread key={props.thread.conversation.id} {...props.thread} />
        ) : (
          <Card className="hidden items-center justify-center p-10 text-sm text-muted-foreground lg:flex">Pick a chat on the left to read and reply.</Card>
        )}
      </div>
    </div>
  );
}

function Thread({ conversation, messages }: { conversation: ConversationRow; messages: ThreadMessage[] }) {
  const router = useRouter();
  const [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [messages.length]);

  useEffect(() => {
    if (conversation.unreadCount > 0) void markWhatsAppRead({ conversationId: conversation.id }).then(() => router.refresh());
  }, [conversation.id, conversation.unreadCount, router]);

  const send = () => {
    setError(null);
    start(async () => {
      const res = await replyWhatsApp({ conversationId: conversation.id, body });
      if (!res.ok) return setError(res.error.message);
      setBody("");
      router.refresh();
    });
  };

  return (
    <Card className="flex min-h-[60vh] flex-col overflow-hidden p-0" data-testid="wa-thread">
      <div className="flex items-center gap-3 border-b px-4 py-3">
        <Link href="/communications/whatsapp" className="lg:hidden" aria-label="Back to chats"><ArrowLeft className="size-5" /></Link>
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium">{conversation.name}</p>
          <p className="text-xs text-muted-foreground">
            {conversation.phone}
            {conversation.propertyName ? ` · ${conversation.propertyName}` : ""}
          </p>
        </div>
        {conversation.guestId ? (
          <Button asChild size="sm" variant="outline"><Link href={`/guests/${conversation.guestId}`}>Guest profile</Link></Button>
        ) : (
          <span className="text-xs text-muted-foreground">Not matched to a guest</span>
        )}
      </div>

      <div className="flex-1 space-y-2 overflow-y-auto bg-muted/40 p-4" style={{ maxHeight: "60vh" }}>
        {messages.map((m) => (
          <div key={m.id} className={`flex ${m.direction === "OUT" ? "justify-end" : "justify-start"}`}>
            <div className={`max-w-[85%] rounded-lg px-3 py-2 text-sm shadow-sm ${m.direction === "OUT" ? "bg-emerald-100 text-emerald-950 dark:bg-emerald-900 dark:text-emerald-50" : "bg-background"}`}>
              <p className="whitespace-pre-wrap break-words">{m.body}</p>
              <p className="mt-1 flex items-center justify-end gap-1 text-[11px] opacity-70">
                {m.autoReply ? <><Bot className="size-3" aria-hidden /> Auto-reply ·</> : m.sentByName ? <>{m.sentByName} ·</> : null}
                {time(m.at)}
                {m.direction === "OUT" ? <StatusTick status={m.status} /> : null}
              </p>
            </div>
          </div>
        ))}
        <div ref={end} />
      </div>

      <div className="space-y-2 border-t p-3">
        {conversation.windowOpen ? (
          <>
            <Textarea
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder="Type a reply…"
              rows={2}
              maxLength={4000}
              aria-label="Reply"
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && body.trim()) send();
              }}
            />
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-muted-foreground">Ctrl + Enter to send</span>
              <Button onClick={send} disabled={pending || !body.trim()} className="min-h-11">{pending ? "Sending…" : "Send"}</Button>
            </div>
          </>
        ) : (
          <p className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
            The guest last wrote more than 24 hours ago. WhatsApp only allows a free reply within 24 hours of the guest’s message. Call the guest, or wait for them to write again.
          </p>
        )}
        {error ? <p className="text-sm text-red-600" role="alert">{error}</p> : null}
      </div>
    </Card>
  );
}
