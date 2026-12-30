"use client";

/**
 * 12 T-22/T-36 — campaign builder. WhatsApp/SMS target an AI segment or a pasted
 * list. EMAIL is the mass-email path (FR-34..36): a name + subject, audience "all
 * guests with an email" (optionally only this hotel's past guests), a test send
 * to any address, and a confirm step. The server checks consent per guest, sends
 * one email per address, keeps to the daily limit (the reply shows the day plan)
 * and adds each guest's unsubscribe link.
 */
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { launchCampaign, sendCampaignTest } from "../actions";

type Segment = { id: string; name: string; size: number };
type Audience = "ALL_WITH_EMAIL" | "THIS_HOTEL" | "SEGMENT" | "LIST";

const selectClass = "min-h-11 w-full rounded-md border bg-background px-2 text-sm";

export function CampaignBuilder({ templateKeys, segments, propertyId }: { templateKeys: string[]; segments: Segment[]; propertyId: string | null }) {
  const [templateKey, setTemplateKey] = useState(templateKeys[0] ?? "");
  const [channel, setChannel] = useState("EMAIL");
  const [name, setName] = useState("");
  const [subject, setSubject] = useState("");
  const [audience, setAudience] = useState<Audience>("ALL_WITH_EMAIL");
  const [segmentId, setSegmentId] = useState<string>(segments[0]?.id ?? "");
  const [recipients, setRecipients] = useState("");
  const [couponId, setCouponId] = useState("");
  const [testTo, setTestTo] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const isEmail = channel === "EMAIL";
  // WhatsApp/SMS have no "all guests" audience — only a segment or a list.
  const effective: Audience = !isEmail && (audience === "ALL_WITH_EMAIL" || audience === "THIS_HOTEL") ? "SEGMENT" : audience;
  const recipientGuestIds = recipients.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);

  const problem = (): string | null => {
    if (!templateKey) return "Pick a template.";
    if (isEmail && !subject.trim()) return "Write the email subject.";
    if (effective === "SEGMENT" && !segmentId) return "Pick a segment.";
    if (effective === "LIST" && recipientGuestIds.length === 0) return "Add at least one recipient guest id.";
    return null;
  };

  const onLaunch = () => {
    const p = problem();
    if (p) return setMessage(p);
    setConfirming(false);
    startTransition(async () => {
      const res = await launchCampaign({
        templateKey,
        channel,
        name: name.trim() || undefined,
        subject: isEmail ? subject.trim() : undefined,
        audience: effective === "THIS_HOTEL" ? "ALL_WITH_EMAIL" : effective,
        stayedHereOnly: effective === "THIS_HOTEL",
        segmentId: effective === "SEGMENT" ? segmentId : undefined,
        recipientGuestIds: effective === "LIST" ? recipientGuestIds : [],
        couponId: couponId || undefined,
        propertyId: propertyId ?? undefined,
      });
      if (!res.ok) return setMessage(res.error.message);
      const plan = res.data.plan ? ` Sending plan: ${res.data.plan}.` : "";
      setMessage(`Queued ${res.data.enqueued.toLocaleString("en-IN")}, skipped ${res.data.skipped.toLocaleString("en-IN")} (no email, unsubscribed or duplicate).${plan}`);
    });
  };

  const onTest = () => {
    if (!subject.trim()) return setMessage("Write the email subject first.");
    if (!testTo.includes("@")) return setMessage("Type the email address for the test.");
    startTransition(async () => {
      const res = await sendCampaignTest({ templateKey, subject: subject.trim(), toEmail: testTo.trim(), propertyId: propertyId ?? undefined });
      setMessage(res.ok ? `Test email queued to ${testTo.trim()} — it arrives within a minute or two.` : res.error.message);
    });
  };

  return (
    <div className="space-y-3 rounded-md border p-4">
      <p className="font-medium">New campaign</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="ch">Channel</Label>
          <select id="ch" className={selectClass} value={channel} onChange={(e) => { setChannel(e.target.value); setConfirming(false); }}>
            <option value="EMAIL">Email (mass email)</option>
            <option value="WHATSAPP">WhatsApp</option>
            <option value="SMS">SMS</option>
          </select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="tpl">Template</Label>
          <select id="tpl" className={selectClass} value={templateKey} onChange={(e) => setTemplateKey(e.target.value)}>
            {templateKeys.map((k) => <option key={k} value={k}>{k}</option>)}
          </select>
        </div>
      </div>

      {isEmail ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor="cname">Campaign name (for your report)</Label>
            <Input id="cname" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} placeholder="New Year offer 2027" />
          </div>
          <div className="space-y-1">
            <Label htmlFor="subj">Email subject</Label>
            <Input id="subj" value={subject} maxLength={150} onChange={(e) => setSubject(e.target.value)} placeholder="20% off your next stay in Hauz Khas" />
          </div>
        </div>
      ) : null}

      <div className="space-y-1">
        <Label htmlFor="aud">Send to</Label>
        <select id="aud" data-testid="campaign-segment" className={selectClass} value={effective} onChange={(e) => setAudience(e.target.value as Audience)}>
          {isEmail ? <option value="ALL_WITH_EMAIL">All guests with an email</option> : null}
          {isEmail && propertyId ? <option value="THIS_HOTEL">Only guests who stayed at this hotel</option> : null}
          <option value="SEGMENT">A guest segment</option>
          <option value="LIST">Pasted guest ids</option>
        </select>
        {isEmail ? <p className="text-xs text-muted-foreground">Unsubscribed guests and guests without an email are skipped automatically. Each email carries an unsubscribe link.</p> : null}
      </div>
      {effective === "SEGMENT" ? (
        <div className="space-y-1">
          <Label htmlFor="seg">Segment</Label>
          <select id="seg" className={selectClass} value={segmentId} onChange={(e) => setSegmentId(e.target.value)}>
            {segments.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.size})</option>)}
          </select>
          {segments.length === 0 ? <p className="text-xs text-muted-foreground">No segments yet — build them from the AI module.</p> : null}
        </div>
      ) : null}
      {effective === "LIST" ? (
        <div className="space-y-1">
          <Label htmlFor="rcpt">Recipient guest ids</Label>
          <Input id="rcpt" value={recipients} onChange={(e) => setRecipients(e.target.value)} placeholder="guest_a, guest_b" />
        </div>
      ) : null}
      <div className="space-y-1">
        <Label htmlFor="coupon">Coupon id (optional)</Label>
        <Input id="coupon" value={couponId} onChange={(e) => setCouponId(e.target.value)} placeholder="coupon_…" />
      </div>

      {isEmail ? (
        <div className="flex flex-wrap items-end gap-2 rounded-md bg-muted/40 p-3">
          <div className="min-w-0 flex-1 space-y-1">
            <Label htmlFor="testto">Send a test to</Label>
            <Input id="testto" type="email" inputMode="email" value={testTo} onChange={(e) => setTestTo(e.target.value)} placeholder="you@example.com" />
          </div>
          <Button type="button" variant="outline" onClick={onTest} disabled={pending || !templateKey}>Send test</Button>
        </div>
      ) : null}

      {confirming ? (
        <div className="space-y-2 rounded-md border border-amber-500/50 bg-amber-500/10 p-3 text-sm" role="alert">
          <p>This sends to every eligible guest in the chosen audience. Up to the daily limit goes today; the rest follows on the next days. Continue?</p>
          <div className="flex gap-2">
            <Button onClick={onLaunch} disabled={pending}>Yes, launch</Button>
            <Button variant="outline" onClick={() => setConfirming(false)} disabled={pending}>Cancel</Button>
          </div>
        </div>
      ) : (
        <Button onClick={() => { const p = problem(); if (p) setMessage(p); else setConfirming(true); }} disabled={pending || !templateKey} className="w-full">
          {pending ? "Working…" : "Launch campaign"}
        </Button>
      )}
      {message && <p className="text-sm text-muted-foreground" role="status">{message}</p>}
    </div>
  );
}
