/**
 * An OTA voucher PDF attached to a booking (03 FR-OV-5). Access-controlled:
 * resolved through the property-scoped client and needs `reservation:view` on the
 * voucher's property. Read from encrypted storage, served inline, never cached.
 */
import { getCurrentSession } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { db } from "@/lib/db";
import { resolveStorageAdapter } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const session = await getCurrentSession();
  if (!session) return new Response("Unauthorized", { status: 401 });
  const user = session.claims;

  const { id } = await ctx.params;
  const v = await db.scoped(user).otaVoucherRecord.findFirst({ where: { id }, select: { propertyId: true, pdfObjectKey: true, channelRef: true } });
  if (!v) return new Response("Not found", { status: 404 });
  if (!can(user, "reservation:view", v.propertyId)) return new Response("Forbidden", { status: 403 });

  const bytes = await resolveStorageAdapter().get(v.pdfObjectKey);
  const name = v.channelRef.replace(/[^A-Za-z0-9_-]+/g, "");
  return new Response(new Uint8Array(bytes), {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="voucher-${name}.pdf"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
