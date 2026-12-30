"use client";
/**
 * WhatsApp header / footer / buttons editor (12 FR-38) inside a template row.
 * Meta's limits are checked as you type (same `layoutProblem` the server runs);
 * the server re-checks on save.
 */
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { isEmptyLayout, layoutProblem, type WaButton, type WaHeader, type WaLayout } from "../domain/wa-layout";
import { saveWhatsAppLayout } from "../whatsapp-actions";

type HeaderKind = "NONE" | WaHeader["kind"];

const HEADER_OPTIONS: { value: HeaderKind; label: string }[] = [
  { value: "NONE", label: "No header" },
  { value: "TEXT", label: "Text" },
  { value: "IMAGE", label: "Photo (link)" },
  { value: "VIDEO", label: "Video (link)" },
  { value: "DOCUMENT", label: "PDF (link)" },
  { value: "BILL_PDF", label: "Guest's bill PDF" },
];

const BUTTON_LABEL: Record<WaButton["kind"], string> = { QUICK_REPLY: "Quick reply", URL: "Website link", PHONE: "Call" };

function headerFrom(kind: HeaderKind, text: string, url: string): WaHeader | null {
  switch (kind) {
    case "NONE": return null;
    case "TEXT": return { kind, text };
    case "IMAGE": case "VIDEO": return { kind, url };
    case "DOCUMENT": return { kind, url };
    case "BILL_PDF": return { kind };
  }
}

export function WhatsAppLayoutEditor(props: { templateId: string; layout: WaLayout | null; linked: boolean }) {
  const router = useRouter();
  const h = props.layout?.header ?? null;
  const [kind, setKind] = useState<HeaderKind>(h?.kind ?? "NONE");
  const [headerText, setHeaderText] = useState(h?.kind === "TEXT" ? h.text : "");
  const [headerUrl, setHeaderUrl] = useState(h && "url" in h ? h.url : "");
  const [footer, setFooter] = useState(props.layout?.footer ?? "");
  const [buttons, setButtons] = useState<WaButton[]>(props.layout?.buttons ?? []);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();

  const layout: WaLayout = { header: headerFrom(kind, headerText, headerUrl), footer: footer.trim() || null, buttons };
  const problem = isEmptyLayout(layout) ? null : layoutProblem(layout);

  const setButton = (i: number, patch: Partial<WaButton>) =>
    setButtons((bs) => bs.map((b, j) => (j === i ? ({ ...b, ...patch } as WaButton) : b)));
  const addButton = (k: WaButton["kind"]) =>
    setButtons((bs) => [...bs, k === "URL" ? { kind: k, text: "", url: "https://" } : k === "PHONE" ? { kind: k, text: "Call us", phone: "+91" } : { kind: k, text: "" }]);

  const save = () =>
    start(async () => {
      const res = await saveWhatsAppLayout({ templateId: props.templateId, layout: isEmptyLayout(layout) ? null : layout });
      if (!res.ok) return setMsg({ ok: false, text: res.error.message });
      setMsg({ ok: true, text: props.linked ? "Saved. Make the same change to the template on Meta, or sends will fail." : "Saved." });
      router.refresh();
    });

  return (
    <div className="space-y-3 rounded-md border border-dashed p-3">
      <p className="font-medium">Header, footer and buttons</p>

      <div className="space-y-1">
        <Label htmlFor={`wa-h-${props.templateId}`}>Header</Label>
        <select
          id={`wa-h-${props.templateId}`}
          value={kind}
          onChange={(e) => setKind(e.target.value as HeaderKind)}
          className="h-11 w-full rounded-md border bg-background px-3 text-sm"
        >
          {HEADER_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        {kind === "TEXT" ? (
          <Input value={headerText} onChange={(e) => setHeaderText(e.target.value)} maxLength={60} placeholder="e.g. Welcome {{guestName}}" aria-label="Header text" />
        ) : null}
        {kind === "IMAGE" || kind === "VIDEO" || kind === "DOCUMENT" ? (
          <Input value={headerUrl} onChange={(e) => setHeaderUrl(e.target.value)} type="url" inputMode="url" placeholder="https://…" aria-label="Header file link" />
        ) : null}
        {kind === "BILL_PDF" ? (
          <p className="text-xs text-muted-foreground">The guest’s bill is attached as a PDF. Works when sent from a bill (Share → WhatsApp).</p>
        ) : null}
      </div>

      <div className="space-y-1">
        <Label htmlFor={`wa-f-${props.templateId}`}>Footer (optional)</Label>
        <Input id={`wa-f-${props.templateId}`} value={footer} onChange={(e) => setFooter(e.target.value)} maxLength={60} placeholder="e.g. Woodpecker Apartments & Suites" />
      </div>

      <div className="space-y-2">
        <p className="text-sm font-medium">Buttons</p>
        {buttons.map((b, i) => (
          <div key={i} className="space-y-2 rounded-md border p-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-muted-foreground">{`${i + 1}. ${BUTTON_LABEL[b.kind]}`}</span>
              <Button type="button" size="icon" variant="ghost" onClick={() => setButtons((bs) => bs.filter((_, j) => j !== i))} aria-label={`Remove button ${i + 1}`} className="size-11">
                <Trash2 className="size-4" aria-hidden />
              </Button>
            </div>
            <Input value={b.text} onChange={(e) => setButton(i, { text: e.target.value })} maxLength={25} placeholder="Button text" aria-label={`Button ${i + 1} text`} />
            {b.kind === "URL" ? (
              <Input value={b.url} onChange={(e) => setButton(i, { url: e.target.value })} type="url" inputMode="url" placeholder="https://… (may end with {{variable}})" aria-label={`Button ${i + 1} link`} />
            ) : null}
            {b.kind === "PHONE" ? (
              <Input value={b.phone} onChange={(e) => setButton(i, { phone: e.target.value })} type="tel" inputMode="tel" placeholder="+91 98765 43210" aria-label={`Button ${i + 1} phone`} />
            ) : null}
          </div>
        ))}
        <div className="flex flex-wrap gap-2">
          {(["QUICK_REPLY", "URL", "PHONE"] as const).map((k) => (
            <Button key={k} type="button" size="sm" variant="outline" onClick={() => addButton(k)} disabled={buttons.length >= 10} className="min-h-11">
              <Plus className="size-4" aria-hidden /> {BUTTON_LABEL[k]}
            </Button>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">Tip: a “Stop promotions” quick reply lets guests opt out of offers in one tap.</p>
      </div>

      {problem ? <p className="text-sm text-amber-700 dark:text-amber-400" role="status">{problem}</p> : null}
      <Button type="button" onClick={save} disabled={pending || !!problem} className="min-h-11">Save header &amp; buttons</Button>
      {msg ? <p className={msg.ok ? "text-sm text-emerald-700" : "text-sm text-red-600"} role="status">{msg.text}</p> : null}
    </div>
  );
}
