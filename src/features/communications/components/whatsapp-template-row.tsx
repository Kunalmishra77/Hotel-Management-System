"use client";
/**
 * One WhatsApp template on Communications → Templates (12 FR-32): the text to
 * submit on Meta (numbered variables), the variable list for Meta's samples,
 * the header / footer / buttons to create on Meta (FR-38), and the approved Meta
 * template name that links it. Managers edit; others see.
 */
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Copy, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toMetaTemplateText } from "../domain/wa-template";
import { metaLayoutVersion } from "../domain/wa-layout";
import { readWaLayout } from "../schema";
import { linkWhatsAppTemplate } from "../whatsapp-actions";
import { WhatsAppLayoutEditor } from "./whatsapp-layout-editor";

export type WhatsAppTemplateRowProps = {
  id: string;
  templateKey: string;
  language: string;
  body: string;
  providerTemplateId: string | null;
  waLayout?: unknown;
  isActive: boolean;
  canManage: boolean;
};

export function WhatsAppTemplateRow(t: WhatsAppTemplateRowProps) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [ref, setRef] = useState(t.providerTemplateId ?? "");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const meta = toMetaTemplateText(t.body);
  const linked = !!t.providerTemplateId;
  const layout = readWaLayout(t.waLayout);
  const parts = metaLayoutVersion(layout);

  const save = (value: string | null) =>
    start(async () => {
      const res = await linkWhatsAppTemplate({ templateId: t.id, providerTemplateId: value });
      if (!res.ok) return setMsg({ ok: false, text: res.error.message });
      setMsg({ ok: true, text: value ? "Linked. WhatsApp will send this approved template." : "Unlinked." });
      if (!value) setRef("");
      router.refresh();
    });

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(meta.text);
      setMsg({ ok: true, text: "Copied the Meta text." });
    } catch {
      setMsg({ ok: false, text: "Could not copy — select the text and copy it." });
    }
  };

  return (
    <li className="rounded-md border" data-testid="wa-template">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex min-h-11 w-full items-center justify-between gap-3 p-3 text-left">
        <span className="min-w-0">
          <span className="block truncate font-medium">{t.templateKey}</span>
          <span className="text-sm text-muted-foreground">WHATSAPP · {t.language}{t.isActive ? "" : " · inactive"}</span>
        </span>
        {linked ? (
          <span className="flex shrink-0 items-center gap-1 text-xs text-emerald-700 dark:text-emerald-400"><CheckCircle2 className="size-4" aria-hidden /> Linked to Meta</span>
        ) : (
          <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground"><Lock className="size-4" aria-hidden /> Not linked</span>
        )}
      </button>

      {open ? (
        <div className="space-y-3 border-t p-3 text-sm">
          <div className="space-y-1">
            <p className="font-medium">Text to submit on Meta (WhatsApp Manager → Message templates)</p>
            <pre className="whitespace-pre-wrap break-words rounded-md bg-muted p-2 font-sans">{meta.text}</pre>
            <Button type="button" size="sm" variant="outline" onClick={copy}><Copy className="size-4" aria-hidden /> Copy text</Button>
          </div>
          {meta.variables.length ? (
            <div className="space-y-1">
              <p className="font-medium">Variables (Meta asks for a sample of each)</p>
              <ul className="grid gap-1 sm:grid-cols-2">
                {meta.variables.map((v, i) => (
                  <li key={v} className="rounded border px-2 py-1"><span className="font-mono">{`{{${i + 1}}}`}</span> = {v}</li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="text-muted-foreground">This template has no variables.</p>
          )}

          {parts.length ? (
            <div className="space-y-1">
              <p className="font-medium">Also add on Meta</p>
              <ul className="space-y-1">
                {parts.map((p) => (
                  <li key={p.part} className="rounded border px-2 py-1">
                    <span className="font-medium">{p.part}:</span> <span className="break-all">{p.value}</span>
                    {p.sample ? <span className="block text-xs text-muted-foreground">Sample: {p.sample}</span> : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {t.canManage ? <WhatsAppLayoutEditor templateId={t.id} layout={layout} linked={linked} /> : null}

          {t.canManage ? (
            <div className="space-y-2">
              <Label htmlFor={`wa-ref-${t.id}`}>Approved Meta template name</Label>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Input
                  id={`wa-ref-${t.id}`}
                  value={ref}
                  onChange={(e) => setRef(e.target.value)}
                  placeholder="e.g. booking_confirmation"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                />
                <Button type="button" onClick={() => save(ref.trim() || null)} disabled={pending || ref.trim() === (t.providerTemplateId ?? "")} className="min-h-11">Save</Button>
                {linked ? <Button type="button" variant="outline" onClick={() => save(null)} disabled={pending} className="min-h-11">Unlink</Button> : null}
              </div>
              <p className="text-xs text-muted-foreground">
                Save only after Meta shows the template as Approved. If Meta’s language is not “{t.language}”, add it after a colon, e.g. booking_confirmation:en_US.
              </p>
            </div>
          ) : t.providerTemplateId ? (
            <p>Meta template: <span className="font-mono">{t.providerTemplateId}</span></p>
          ) : null}
          {msg ? <p className={msg.ok ? "text-emerald-700" : "text-red-600"} role="status">{msg.text}</p> : null}
        </div>
      ) : null}
    </li>
  );
}
