"use client";
/**
 * WhatsApp auto-reply settings (12 FR-29) + the sandbox test-message box (FR-31).
 * Managers only — the actions re-check `communication:template-manage`.
 */
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { saveWhatsAppSettings, simulateInboundWhatsApp } from "../whatsapp-actions";
import type { WhatsAppSettingsValue } from "../domain/auto-reply";

export function WhatsAppSettingsCard({ settings, live }: { settings: WhatsAppSettingsValue; live: boolean }) {
  const router = useRouter();
  const [s, setS] = useState(settings);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const [sim, setSim] = useState({ from: "", name: "", text: "Hi, is a room available this weekend?" });

  const save = () =>
    start(async () => {
      const res = await saveWhatsAppSettings(s);
      setMsg(res.ok ? { ok: true, text: res.data.enabled ? "Saved. Auto-reply is on." : "Saved. Auto-reply is off." } : { ok: false, text: res.error.message });
      if (res.ok) router.refresh();
    });

  const simulate = () =>
    start(async () => {
      const res = await simulateInboundWhatsApp(sim);
      setMsg(res.ok ? { ok: true, text: "Test message received. It is now in the inbox." } : { ok: false, text: res.error.message });
      if (res.ok) router.refresh();
    });

  return (
    <Card className="space-y-4 p-4" data-testid="wa-settings">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold">Auto-reply</h2>
          <p className="text-xs text-muted-foreground">Sent once to a guest who writes in, then not again for {s.cooldownHours} hours. Skipped when staff replied in the last 30 minutes.</p>
        </div>
        <Switch checked={s.enabled} onCheckedChange={(v) => setS({ ...s, enabled: v })} aria-label="Auto-reply on or off" />
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <div className="space-y-1">
          <Label htmlFor="wa-open">Office opens</Label>
          <Input id="wa-open" type="time" value={s.officeOpen} onChange={(e) => setS({ ...s, officeOpen: e.target.value })} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="wa-close">Office closes</Label>
          <Input id="wa-close" type="time" value={s.officeClose} onChange={(e) => setS({ ...s, officeClose: e.target.value })} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="wa-cool">Don’t repeat for (hours)</Label>
          <Input id="wa-cool" type="number" inputMode="numeric" min={1} max={72} value={s.cooldownHours} onChange={(e) => setS({ ...s, cooldownHours: Number(e.target.value) || 1 })} />
        </div>
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="wa-in">Reply during office hours</Label>
          <Textarea id="wa-in" rows={3} value={s.inHoursText} onChange={(e) => setS({ ...s, inHoursText: e.target.value })} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="wa-after">Reply after office hours</Label>
          <Textarea id="wa-after" rows={3} value={s.afterHoursText} onChange={(e) => setS({ ...s, afterHoursText: e.target.value })} />
        </div>
      </div>
      <p className="text-xs text-muted-foreground">A guest who sends STOP is taken off offers on WhatsApp (booking messages still go). START turns offers back on.</p>
      <Button onClick={save} disabled={pending} className="min-h-11">Save auto-reply</Button>

      {!live ? (
        <div className="space-y-2 border-t pt-4">
          <h3 className="text-sm font-semibold">Try a test message</h3>
          <p className="text-xs text-muted-foreground">WhatsApp is not connected yet. This pretends a guest wrote in, so you can see the inbox and the auto-reply. Nothing is sent to anyone.</p>
          <div className="grid gap-2 sm:grid-cols-[1fr_1fr]">
            <Input type="tel" inputMode="tel" placeholder="Guest number, e.g. 98100 00000" value={sim.from} onChange={(e) => setSim({ ...sim, from: e.target.value })} aria-label="Guest number" />
            <Input placeholder="Name on WhatsApp (optional)" value={sim.name} onChange={(e) => setSim({ ...sim, name: e.target.value })} aria-label="Name on WhatsApp" />
          </div>
          <Textarea rows={2} value={sim.text} onChange={(e) => setSim({ ...sim, text: e.target.value })} aria-label="Test message" />
          <Button variant="outline" onClick={simulate} disabled={pending || !sim.from.trim()} className="min-h-11">Receive test message</Button>
        </div>
      ) : null}

      {msg ? <p className={`text-sm ${msg.ok ? "text-emerald-700" : "text-red-600"}`} role="status">{msg.text}</p> : null}
    </Card>
  );
}
