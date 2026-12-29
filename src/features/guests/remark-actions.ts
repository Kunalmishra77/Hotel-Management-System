"use server";

/**
 * Staff-only guest remarks + tag — spec 04 FR-20 (client 29 Dec 2026).
 *
 * Remarks are insert-only: a wrong note is struck out, never edited or deleted,
 * so what staff were told about a guest is always traceable. Remarks are
 * internal: never shown on the guest's website, bills, exports or sent to AI.
 */
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { authorize } from "@/lib/permissions";
import { writeAudit } from "@/lib/audit";
import { emitEvent } from "@/lib/events";
import { NotFoundError } from "@/lib/errors";
import { toResult, type Result } from "@/lib/result";
import { guestDb, withGuestContext } from "./internal";
import { addGuestRemarkSchema, setGuestStaffTagSchema, strikeGuestRemarkSchema } from "./schema";

export async function addGuestRemark(input: unknown): Promise<Result<{ id: string }>> {
  return toResult(async () => {
    const data = addGuestRemarkSchema.parse(input);
    const user = await requireUser();
    authorize(user, "guest:manage");
    const prisma = guestDb();
    const out = await withGuestContext(user, () =>
      prisma.$transaction(async (tx) => {
        const guest = await tx.guest.findFirst({ where: { id: data.guestId, orgId: user.orgId, deletedAt: null }, select: { id: true } });
        if (!guest) throw new NotFoundError("Guest not found");
        const row = await tx.guestRemark.create({
          data: {
            orgId: user.orgId,
            guestId: guest.id,
            reservationId: data.reservationId ?? null,
            body: data.body,
            createdById: user.userId,
            createdByName: user.name,
          },
          select: { id: true },
        });
        // The remark text stays out of the event + audit payloads: internal notes about a person are PII.
        await emitEvent(tx, { type: "GuestRemarkAdded", aggregateId: guest.id, payload: { guestId: guest.id, remarkId: row.id } });
        await writeAudit(tx, { action: "guest:remark-add", entityType: "GuestRemark", entityId: row.id, after: { guestId: guest.id, length: data.body.length } });
        return row;
      }),
    );
    revalidatePath(`/guests/${data.guestId}`);
    if (data.reservationId) revalidatePath(`/bookings/${data.reservationId}`);
    return out;
  });
}

export async function strikeGuestRemark(input: unknown): Promise<Result<{ id: string }>> {
  return toResult(async () => {
    const data = strikeGuestRemarkSchema.parse(input);
    const user = await requireUser();
    authorize(user, "guest:manage");
    const prisma = guestDb();
    const out = await withGuestContext(user, () =>
      prisma.$transaction(async (tx) => {
        const r = await tx.guestRemark.findFirst({ where: { id: data.remarkId, orgId: user.orgId, struckAt: null }, select: { id: true, guestId: true } });
        if (!r) throw new NotFoundError("Remark not found");
        await tx.guestRemark.update({ where: { id: r.id }, data: { struckAt: new Date(), struckById: user.userId } });
        await emitEvent(tx, { type: "GuestRemarkStruck", aggregateId: r.guestId, payload: { guestId: r.guestId, remarkId: r.id } });
        await writeAudit(tx, { action: "guest:remark-strike", entityType: "GuestRemark", entityId: r.id, after: { guestId: r.guestId } });
        return r;
      }),
    );
    revalidatePath(`/guests/${out.guestId}`);
    return { id: out.id };
  });
}

export async function setGuestStaffTag(input: unknown): Promise<Result<{ id: string }>> {
  return toResult(async () => {
    const data = setGuestStaffTagSchema.parse(input);
    const user = await requireUser();
    authorize(user, "guest:manage");
    const prisma = guestDb();
    await withGuestContext(user, () =>
      prisma.$transaction(async (tx) => {
        const g = await tx.guest.findFirst({ where: { id: data.guestId, orgId: user.orgId, deletedAt: null }, select: { id: true, staffTag: true } });
        if (!g) throw new NotFoundError("Guest not found");
        await tx.guest.update({ where: { id: g.id }, data: { staffTag: data.tag } });
        await emitEvent(tx, { type: "GuestTagChanged", aggregateId: g.id, payload: { guestId: g.id, tag: data.tag } });
        await writeAudit(tx, { action: "guest:tag", entityType: "Guest", entityId: g.id, before: { staffTag: g.staffTag }, after: { staffTag: data.tag } });
      }),
    );
    revalidatePath(`/guests/${data.guestId}`);
    return { id: data.guestId };
  });
}
