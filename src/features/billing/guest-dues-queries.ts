/**
 * Guest → "Payments & dues" (06 FR-GD-1, client 31 Dec 2026). Every stay of the
 * guest the user can see (property-scoped), with what it billed, what was paid
 * and what it still owes; totals on one line. Money from the folios only.
 */
import "server-only";
import type { SessionClaims } from "@/lib/auth/claims";
import { authorize } from "@/lib/permissions";
import { folioBalance } from "./domain/balance";
import { dueRows, type DueStay } from "./domain/guest-dues";
import { billingDb } from "./internal";

export type GuestDueStay = {
  reservationId: string;
  code: string;
  propertyName: string;
  status: string;
  checkInDate: Date;
  checkOutDate: Date;
  chargedPaise: number;
  paidPaise: number;
  duePaise: number;
};
export type GuestDues = { chargedPaise: number; paidPaise: number; duePaise: number; stays: GuestDueStay[] };

type Tx = Pick<ReturnType<typeof billingDb>, "folio">;

/** The guest's folios with balances (shared by the card and the payment action). */
export async function loadGuestFolios(client: Tx, guestId: string) {
  const folios = await client.folio.findMany({
    where: { reservation: { guestId } },
    select: {
      id: true,
      propertyId: true,
      lines: { select: { amountPaise: true, cgstPaise: true, sgstPaise: true, igstPaise: true } },
      payments: { select: { amountPaise: true, isRefund: true } },
      reservation: { select: { id: true, code: true, status: true, checkInDate: true, checkOutDate: true, transferredFromId: true, property: { select: { name: true } } } },
    },
  });
  return folios.flatMap((f) => {
    const r = f.reservation;
    if (!r) return [];
    const charged = f.lines.reduce((s, l) => s + Number(l.amountPaise) + l.cgstPaise + l.sgstPaise + l.igstPaise, 0);
    const paid = f.payments.reduce((s, p) => s + (p.isRefund ? -Number(p.amountPaise) : Number(p.amountPaise)), 0);
    const balance = folioBalance(f.lines, f.payments);
    const due: DueStay = { reservationId: r.id, folioId: f.id, transferredFromId: r.transferredFromId, checkInDate: r.checkInDate, balancePaise: balance };
    return [{ folioId: f.id, propertyId: f.propertyId, r, charged, paid, due }];
  });
}

export async function getGuestDues(user: SessionClaims, guestId: string): Promise<GuestDues> {
  const rows = await loadGuestFolios(billingDb(user), guestId);
  for (const p of new Set(rows.map((x) => x.propertyId))) authorize(user, "folio:view", p);
  const dueBy = new Map(dueRows(rows.map((x) => x.due)).map((d) => [d.reservationId, d.duePaise]));
  const stays = rows
    .filter((x) => x.charged !== 0 || x.paid !== 0)
    .map((x) => ({
      reservationId: x.r.id, code: x.r.code, propertyName: x.r.property.name, status: x.r.status,
      checkInDate: x.r.checkInDate, checkOutDate: x.r.checkOutDate,
      chargedPaise: x.charged, paidPaise: x.paid, duePaise: dueBy.get(x.r.id) ?? 0,
    }))
    .sort((a, b) => b.checkInDate.getTime() - a.checkInDate.getTime());
  return {
    chargedPaise: stays.reduce((s, x) => s + x.chargedPaise, 0),
    paidPaise: stays.reduce((s, x) => s + x.paidPaise, 0),
    duePaise: stays.reduce((s, x) => s + x.duePaise, 0),
    stays,
  };
}
