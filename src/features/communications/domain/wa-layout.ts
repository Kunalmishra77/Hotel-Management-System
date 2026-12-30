/**
 * WhatsApp template header / footer / buttons — 12 FR-38/39 (client, 30 Dec 2026). PURE.
 *
 * The body keeps its FR-32 mapping (wa-template.ts). This adds the parts Meta
 * approves around it. Two rules keep our copy and Meta's in step:
 *  - a TEXT header may hold ONE `{{variable}}` → Meta's header `{{1}}`;
 *  - a URL button may end in ONE `{{variable}}` → Meta's dynamic URL suffix `{{1}}`.
 * Their values are captured at enqueue (`waSendValues`) because the worker only
 * has the rendered text, exactly like the body params.
 */
import { metaParam } from "./wa-template";
import type { RenderContext } from "./render";

export type WaHeader =
  | { kind: "TEXT"; text: string }
  | { kind: "IMAGE"; url: string }
  | { kind: "VIDEO"; url: string }
  | { kind: "DOCUMENT"; url: string; filename?: string | null }
  /** The guest's own bill PDF, uploaded to Meta at send time (FR-39). */
  | { kind: "BILL_PDF" };

export type WaButton =
  | { kind: "QUICK_REPLY"; text: string }
  | { kind: "URL"; text: string; url: string }
  | { kind: "PHONE"; text: string; phone: string };

export type WaLayout = { header?: WaHeader | null; footer?: string | null; buttons?: WaButton[] };

/** Values captured at enqueue for the header / dynamic URL buttons. */
export type WaSendValues = { headerText?: string; buttonParams?: { index: number; text: string }[] };

const VAR = /\{\{\s*([\w.]+)\s*\}\}/g;
const TRAILING_VAR = /\{\{\s*([\w.]+)\s*\}\}$/;

const varsIn = (s: string): string[] => [...s.matchAll(VAR)].map((m) => m[1] ?? "");
const isHttps = (u: string): boolean => /^https:\/\/[^\s/$.?#][^\s]*$/i.test(u);

/** True when nothing beyond the body is set (store null instead). */
export function isEmptyLayout(l: WaLayout | null | undefined): boolean {
  return !l || (!l.header && !l.footer?.trim() && !(l.buttons?.length));
}

/** The first Meta rule this layout breaks, in words a manager understands; null = fine. */
export function layoutProblem(l: WaLayout): string | null {
  const h = l.header;
  if (h?.kind === "TEXT") {
    if (!h.text.trim()) return "Header text is empty.";
    if (h.text.length > 60) return "Header text can be at most 60 characters.";
    if (varsIn(h.text).length > 1) return "Header text can have only one {{variable}}.";
  }
  if ((h?.kind === "IMAGE" || h?.kind === "VIDEO" || h?.kind === "DOCUMENT") && !isHttps(h.url.trim())) {
    return "The header file must be a public https:// link.";
  }
  if (l.footer && l.footer.length > 60) return "Footer can be at most 60 characters.";
  if (l.footer && varsIn(l.footer).length) return "Footer cannot have variables.";
  const buttons = l.buttons ?? [];
  if (buttons.length > 10) return "At most 10 buttons.";
  if (buttons.filter((b) => b.kind === "URL").length > 2) return "At most 2 website buttons.";
  if (buttons.filter((b) => b.kind === "PHONE").length > 1) return "At most 1 call button.";
  for (const [i, b] of buttons.entries()) {
    const n = `Button ${i + 1}`;
    if (!b.text.trim()) return `${n}: text is empty.`;
    if (b.text.length > 25) return `${n}: text can be at most 25 characters.`;
    if (varsIn(b.text).length) return `${n}: button text cannot have variables.`;
    if (b.kind === "URL") {
      const vars = varsIn(b.url);
      if (vars.length > 1 || (vars.length === 1 && !TRAILING_VAR.test(b.url.trim()))) {
        return `${n}: a link can have one {{variable}}, only at the very end.`;
      }
      if (!isHttps(b.url.trim().replace(TRAILING_VAR, "x"))) return `${n}: the link must start with https://`;
      if (b.url.length > 2000) return `${n}: the link is too long.`;
    }
    if (b.kind === "PHONE" && !/^\+?[0-9][0-9 -]{6,19}$/.test(b.phone.trim())) {
      return `${n}: enter the phone number with country code, e.g. +91 98765 43210.`;
    }
  }
  return null;
}

export type MetaLayoutPart = { part: string; value: string; sample?: string };

/**
 * What to create on Meta (WhatsApp Manager → template), part by part, with the
 * sample Meta asks for on each variable / media header.
 */
export function metaLayoutVersion(l: WaLayout | null | undefined): MetaLayoutPart[] {
  if (!l) return [];
  const out: MetaLayoutPart[] = [];
  const h = l.header;
  if (h?.kind === "TEXT") {
    const v = varsIn(h.text)[0];
    out.push({ part: "Header (Text)", value: h.text.replace(VAR, "{{1}}"), ...(v ? { sample: `{{1}} = ${v}` } : {}) });
  } else if (h?.kind === "IMAGE" || h?.kind === "VIDEO") {
    out.push({ part: `Header (${h.kind === "IMAGE" ? "Image" : "Video"})`, value: h.url, sample: "Upload this same file as Meta's sample" });
  } else if (h?.kind === "DOCUMENT") {
    out.push({ part: "Header (Document)", value: h.url, sample: "Upload this same PDF as Meta's sample" });
  } else if (h?.kind === "BILL_PDF") {
    out.push({ part: "Header (Document)", value: "The guest's bill PDF", sample: "Upload any one bill PDF as Meta's sample" });
  }
  if (l.footer?.trim()) out.push({ part: "Footer", value: l.footer.trim() });
  for (const [i, b] of (l.buttons ?? []).entries()) {
    const n = `Button ${i + 1}`;
    if (b.kind === "QUICK_REPLY") out.push({ part: `${n} (Quick reply)`, value: b.text });
    if (b.kind === "PHONE") out.push({ part: `${n} (Call phone number)`, value: `${b.text} → ${b.phone.trim()}` });
    if (b.kind === "URL") {
      const v = varsIn(b.url)[0];
      out.push({
        part: `${n} (Visit website${v ? ", Dynamic" : ", Static"})`,
        value: `${b.text} → ${b.url.trim().replace(TRAILING_VAR, "{{1}}")}`,
        ...(v ? { sample: `{{1}} = ${v}` } : {}),
      });
    }
  }
  return out;
}

/** The header-text and dynamic-URL values for one recipient, captured at enqueue. */
export function waSendValues(l: WaLayout | null | undefined, context: RenderContext): WaSendValues {
  if (!l) return {};
  const out: WaSendValues = {};
  if (l.header?.kind === "TEXT") {
    const v = varsIn(l.header.text)[0];
    if (v) out.headerText = metaParam(context[v]);
  }
  const buttonParams: { index: number; text: string }[] = [];
  for (const [index, b] of (l.buttons ?? []).entries()) {
    if (b.kind !== "URL") continue;
    const m = TRAILING_VAR.exec(b.url.trim());
    if (m?.[1]) buttonParams.push({ index, text: encodeURIComponent(metaParam(context[m[1]])) });
  }
  if (buttonParams.length) out.buttonParams = buttonParams;
  return out;
}

/** What the worker must put in the header at send time (12 FR-39). */
export type HeaderPlan =
  | { type: "none" }
  | { type: "bill" }
  | { type: "text"; text: string }
  | { type: "image" | "video"; link: string }
  | { type: "document"; link: string; filename?: string | null };

/**
 * A static text header needs no parameter (Meta already has it); every media
 * header does. `headerText` = the value captured at enqueue.
 */
export function headerPlan(l: WaLayout | null | undefined, headerText: string | undefined): HeaderPlan {
  const h = l?.header;
  if (!h) return { type: "none" };
  switch (h.kind) {
    case "TEXT": return varsIn(h.text).length ? { type: "text", text: headerText ?? "-" } : { type: "none" };
    case "IMAGE": return { type: "image", link: h.url.trim() };
    case "VIDEO": return { type: "video", link: h.url.trim() };
    case "DOCUMENT": return { type: "document", link: h.url.trim(), filename: h.filename ?? null };
    case "BILL_PDF": return { type: "bill" };
  }
}

/** Untrusted `waButtonParams` from an event payload → clean list. */
export function readButtonParams(v: unknown): { index: number; text: string }[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out = v
    .map((b) => (b && typeof b === "object" ? (b as Record<string, unknown>) : null))
    .filter((b): b is Record<string, unknown> => !!b && Number.isInteger(b.index) && typeof b.text === "string")
    .map((b) => ({ index: b.index as number, text: b.text as string }));
  return out.length ? out : undefined;
}
