import { localDayInstants, localToday, DEFAULT_TZ } from "@/lib/local-day";

/**
 * The date printed on a corrected bill (spec 06 FR-RV-4, client 29 Dec 2026).
 * Staff may move a bill to another day; never to a future day. A chosen day is
 * stored at 12:00 property-local so it reads as that day in every register.
 * `issuedOn` empty = keep the bill's current date.
 */
export type BillDateResult = { ok: true; issuedAt: Date | null } | { ok: false; message: string };

export function resolveBillDate(issuedOn: string | undefined, now: Date = new Date(), tz: string = DEFAULT_TZ): BillDateResult {
  if (!issuedOn) return { ok: true, issuedAt: null };
  const day = new Date(`${issuedOn}T00:00:00.000Z`);
  if (Number.isNaN(day.getTime())) return { ok: false, message: "Choose a valid bill date." };
  if (day.getTime() > localToday(tz, now).getTime()) return { ok: false, message: "The bill date can't be in the future." };
  return { ok: true, issuedAt: new Date(localDayInstants(day, tz).start.getTime() + 12 * 3_600_000) };
}
