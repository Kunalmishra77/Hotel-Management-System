/**
 * 12 FR-36 — RFC 8058 one-click unsubscribe. Gmail/Yahoo POST
 * "List-Unsubscribe=One-Click" here from the inbox's own Unsubscribe button.
 * Token-gated (no session). Always 200 for a well-formed request so mailbox
 * providers do not retry; an invalid token changes nothing.
 */
import { unsubscribeByToken } from "@/features/communications/unsubscribe";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(_request: Request, context: { params: Promise<{ token: string }> }): Promise<Response> {
  const { token } = await context.params;
  if (token.length > 120) return Response.json({ status: "invalid" }, { status: 400 });
  try {
    const status = await unsubscribeByToken(token);
    return Response.json({ status }, { status: 200 });
  } catch (e) {
    logger.error("unsubscribe.one_click_failed", { reason: e instanceof Error ? e.message : "unknown" });
    return Response.json({ status: "error" }, { status: 500 });
  }
}
