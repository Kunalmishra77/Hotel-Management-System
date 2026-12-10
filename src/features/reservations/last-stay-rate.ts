/**
 * A returning guest's last room rate — 03 FR-RR-1 (client, 10 Dec 2026).
 *
 * A guest who stayed before is booked at what they paid last time, not the room's
 * current base rate ("2 din pehle 2,500/night pe gaya tha → aaj bhi 2,500").
 * The booking form uses it as the DEFAULT only; staff can still type any rate.
 *
 * "Last stay" = the guest's most recent stay that actually happened (in-house or
 * checked out) with a non-zero rate — at this property first (rates differ by
 * property), else at any property the user can see. Cancelled / no-show / ₹0
 * stays are not a price the guest paid.
 */
import { db } from "@/lib/db";
import { authorize } from "@/lib/permissions";
import type { SessionClaims } from "@/lib/auth/claims";

export type LastStayRate = {
  /** Pre-tax nightly rate of that stay (Reservation.ratePaise). */
  ratePaise: number;
  code: string;
  checkInDate: Date;
  propertyName: string;
  sameProperty: boolean;
};

export async function lastStayRate(
  user: SessionClaims,
  input: { guestId: string; propertyId: string },
): Promise<LastStayRate | null> {
  authorize(user, "reservation:view", input.propertyId);
  const base = { guestId: input.guestId, status: { in: ["IN_HOUSE", "CHECKED_OUT"] as ("IN_HOUSE" | "CHECKED_OUT")[] }, ratePaise: { gt: 0 } };
  const select = { ratePaise: true, code: true, checkInDate: true, propertyId: true, property: { select: { name: true } } } as const;
  const orderBy = [{ checkInDate: "desc" as const }, { createdAt: "desc" as const }];
  const scoped = db.scoped(user);
  const r =
    (await scoped.reservation.findFirst({ where: { ...base, propertyId: input.propertyId }, select, orderBy })) ??
    (await scoped.reservation.findFirst({ where: base, select, orderBy }));
  if (!r) return null;
  return {
    ratePaise: r.ratePaise, code: r.code, checkInDate: r.checkInDate,
    propertyName: r.property.name, sameProperty: r.propertyId === input.propertyId,
  };
}
