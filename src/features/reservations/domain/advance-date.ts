import { DEFAULT_TZ, localDayInstants } from "@/lib/local-day";

/**
 * The instant to stamp on the advance folio payment when the guest paid it on
 * `day` (a property-local calendar day held at UTC midnight, as `@db.Date` reads).
 * Mid-day local time keeps it inside that day in every report window; capped at
 * `now` so an advance paid "today" is never stamped later than the check-in that
 * posts it (client, 10 Dec 2026 — advance paid before the booking is keyed in).
 */
export function advanceReceivedAt(day: Date, tz: string = DEFAULT_TZ, now: Date = new Date()): Date {
  const midday = new Date(localDayInstants(day, tz).start.getTime() + 12 * 3_600_000);
  return midday.getTime() > now.getTime() ? now : midday;
}
