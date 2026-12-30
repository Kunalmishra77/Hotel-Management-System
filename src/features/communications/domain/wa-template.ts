/**
 * WhatsApp template mapping — 12 FR-32 (client, 30 Dec 2026). PURE.
 *
 * Our templates use named placeholders (`{{guestName}}`); Meta approves templates
 * with numbered ones (`{{1}}`). The bridge is ORDER: the n-th distinct variable
 * in our body (first-seen) is Meta's `{{n}}`. The same order is used to submit
 * the template for approval (`toMetaTemplateText`) and to fill it at send time
 * (`templateParams`), so the two can never drift apart.
 */
import { templateVariables, type RenderContext } from "./render";

const PLACEHOLDER = /\{\{\s*([\w.]+)\s*\}\}/g;

/** The body Meta should approve: each `{{var}}` → `{{n}}` (repeats reuse their number). */
export function toMetaTemplateText(body: string): { text: string; variables: string[] } {
  const variables = templateVariables(body);
  const index = new Map(variables.map((v, i) => [v, i + 1]));
  const text = body.replace(PLACEHOLDER, (_m, name: string) => `{{${index.get(name) ?? 0}}}`);
  return { text, variables };
}

/**
 * Meta refuses a parameter with a newline/tab or more than 4 consecutive spaces,
 * and an empty one. Clean rather than fail: the meaning survives on one line.
 */
export function metaParam(value: unknown): string {
  const s = String(value ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/ {4,}/g, "   ")
    .trim();
  return (s || "-").slice(0, 1024);
}

/** The body parameters, in Meta's {{1}}..{{n}} order, from the render context. */
export function templateParams(body: string, context: RenderContext): string[] {
  return templateVariables(body).map((v) => metaParam(context[v]));
}
