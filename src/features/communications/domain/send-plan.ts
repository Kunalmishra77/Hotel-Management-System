/**
 * Daily send plan for mass email — 12 FR-35. PURE.
 *
 * Amazon SES (and good sender reputation) wants a steady daily volume, so a
 * campaign never puts more than `cap` marketing emails on one property-local day.
 * Emails already planned for a day (earlier campaigns) count against it. What
 * does not fit today rolls to the next day(s), starting at `startMinutes` local
 * (10:00 by default) — today's share goes now.
 */
import { localEpochDay, zonedWallTimeToUtc } from "./tz";

export type DaySlot = {
  /** Property-local epoch day the batch belongs to. */
  epochDay: number;
  /** When the batch may start: `null` = now (today), else that day's start time. */
  sendAt: Date | null;
  count: number;
};

export type PlanInput = {
  now: Date;
  count: number;
  cap: number;
  /** Marketing emails already planned per local epoch day. */
  usedByDay: Record<number, number>;
  timeZone: string;
  /** Local minutes-of-day a rolled-over batch starts at (default 10:00). */
  startMinutes?: number;
};

/** Split `count` emails into day batches that never exceed `cap` per day. */
export function planSendDays(input: PlanInput): DaySlot[] {
  const cap = Math.max(1, Math.floor(input.cap));
  const start = input.startMinutes ?? 600;
  const today = localEpochDay(input.now, input.timeZone);
  const slots: DaySlot[] = [];
  let left = Math.max(0, Math.floor(input.count));
  // A hard stop keeps a bad cap/usage map from looping forever (≈ 3 years of days).
  for (let day = today; left > 0 && day < today + 1_000; day += 1) {
    const free = cap - (input.usedByDay[day] ?? 0);
    if (free <= 0) continue;
    const n = Math.min(free, left);
    slots.push({ epochDay: day, sendAt: day === today ? null : zonedWallTimeToUtc(day, start, input.timeZone), count: n });
    left -= n;
  }
  return slots;
}

/** Expand a plan into one send time per recipient, in recipient order. */
export function sendTimesFromPlan(slots: DaySlot[]): (Date | null)[] {
  return slots.flatMap((s) => Array.from({ length: s.count }, () => s.sendAt));
}

/** "today 2,000 · 31 Dec 345" — the plan as staff read it. */
export function describePlan(slots: DaySlot[], timeZone: string, now: Date): string {
  const today = localEpochDay(now, timeZone);
  return slots
    .map((s) => {
      const label =
        s.epochDay === today
          ? "today"
          : new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(s.epochDay * 86_400_000));
      return `${label} ${s.count.toLocaleString("en-IN")}`;
    })
    .join(" · ");
}
