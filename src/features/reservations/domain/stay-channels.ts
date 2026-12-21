/**
 * Which channel sold which nights of a stay (03 FR-RT-1, client 21 Dec 2026) —
 * pure, client-safe.
 *
 * A guest can book night 1 on MakeMyTrip (prepaid) and extend directly at the
 * desk. "Fix room rate" re-priced every night, so correcting the direct nights
 * also overwrote the prepaid OTA night: its bill stopped matching the money the
 * OTA collected (BK-PRACNUA7 went to ₹-424.58). Rate changes on such a stay are
 * therefore scoped to one channel's nights, or explicitly to all of them.
 */
import { sourceForNight, type StaySpan } from "@/features/billing/domain/bill-parts";

export type StayChannel = { source: string; nights: string[] };

/** Scope value meaning "every night, whatever channel sold it". */
export const ALL_CHANNELS = "ALL";

const DAY_MS = 86_400_000;

/** The stay's nights grouped by the channel they were sold through, in stay order. */
export function stayChannels(bookingSource: string, extensions: readonly StaySpan[], checkIn: Date, checkOut: Date): StayChannel[] {
  const out = new Map<string, string[]>();
  // A day-use stay (same day in and out) still carries one night's charge.
  const end = Math.max(checkOut.getTime(), checkIn.getTime() + 1);
  for (let t = checkIn.getTime(); t < end; t += DAY_MS) {
    const night = new Date(t);
    const source = sourceForNight(bookingSource, extensions, night);
    out.set(source, [...(out.get(source) ?? []), night.toISOString().slice(0, 10)]);
  }
  return [...out].map(([source, nights]) => ({ source, nights }));
}
