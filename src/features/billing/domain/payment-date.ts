import { localDayInstants, localToday, DEFAULT_TZ } from "@/lib/local-day";

/**
 * Back-dated payments (spec 06 FR-8a, client 23 Dec 2026): a guest who pays late
 * at night is often entered by reception the next morning, so Take payment lets
 * staff pick the day the money actually came in. Default is today.
 *
 * Rules: never a future day; at most `MAX_BACKDATE_DAYS` back (catches a
 * mistyped year). A past day is stored at 12:00 property-local, so the payment
 * falls on that local day in every report whatever the reader's timezone.
 */
export const MAX_BACKDATE_DAYS = 60;
const DAY_MS = 86_400_000;

export type PaymentDateResult = { ok: true; receivedAt: Date | null } | { ok: false; message: string };

/** `receivedOn` is `yyyy-mm-dd` (local). `receivedAt: null` = "now" (today's payment). */
export function resolveReceivedAt(receivedOn: string | undefined, now: Date = new Date(), tz: string = DEFAULT_TZ): PaymentDateResult {
  if (!receivedOn) return { ok: true, receivedAt: null };
  const day = new Date(`${receivedOn}T00:00:00.000Z`);
  if (Number.isNaN(day.getTime())) return { ok: false, message: "Choose a valid payment date." };
  const today = localToday(tz, now);
  if (day.getTime() > today.getTime()) return { ok: false, message: "The payment date can't be in the future." };
  if (day.getTime() === today.getTime()) return { ok: true, receivedAt: null };
  if (today.getTime() - day.getTime() > MAX_BACKDATE_DAYS * DAY_MS) {
    return { ok: false, message: `The payment date can be at most ${MAX_BACKDATE_DAYS} days back.` };
  }
  return { ok: true, receivedAt: new Date(localDayInstants(day, tz).start.getTime() + 12 * 3_600_000) };
}
