/**
 * One "New check-out date" for a stay (client, 2 Jan 2027): a guest booked for a
 * month who leaves early must be able to move the check-out to ANY date from
 * today on — not only a later one. Earlier than the booked check-out shortens
 * the stay (shortenStay), later extends it (extendStay). Never before today:
 * a night that already passed can't be un-stayed (press Check out instead).
 *
 * Pure: all dates are YYYY-MM-DD strings (property-local business dates), so
 * plain string comparison orders them.
 */
export type CheckOutChange =
  | { mode: "extend"; nights: number }
  | { mode: "shorten"; nightsOff: number }
  | { mode: "none" };

const DAY = 86_400_000;
const addDays = (ymd: string, n: number): string => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string): number => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);

/**
 * The earliest check-out the date picker offers. An in-house guest can leave
 * from today on (but always after the first night); a not-yet-arrived booking
 * only extends here — its dates change through Edit dates.
 */
export function earliestCheckOut(p: { inHouse: boolean; checkInDate: string; checkOutDate: string; today: string }): string {
  if (!p.inHouse) return p.checkOutDate;
  const firstNight = addDays(p.checkInDate, 1);
  const earliest = p.today > firstNight ? p.today : firstNight;
  // Booked date already passed (overdue): nothing to shorten — only later dates.
  return earliest < p.checkOutDate ? earliest : p.checkOutDate;
}

/** What picking `date` does to the stay, or why it can't be used. */
export function checkOutChange(p: {
  inHouse: boolean; checkInDate: string; checkOutDate: string; today: string; date: string;
}): CheckOutChange & { blocker: string | null } {
  const fmt = (ymd: string) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
  if (!p.date) return { mode: "none", blocker: "Pick the new check-out date." };
  if (p.date > p.checkOutDate) return { mode: "extend", nights: daysBetween(p.checkOutDate, p.date), blocker: null };
  if (p.date === p.checkOutDate) {
    return { mode: "none", blocker: `That is already the check-out (${fmt(p.checkOutDate)}). Pick a later date to extend${p.inHouse ? " or an earlier one if the guest leaves sooner" : ""}.` };
  }
  if (!p.inHouse) {
    return { mode: "none", blocker: `The new check-out must be after the current one (${fmt(p.checkOutDate)}). To make a future booking shorter use Edit dates.` };
  }
  const min = earliestCheckOut(p);
  if (p.date < min) {
    return { mode: "none", blocker: `The check-out can't be before ${fmt(min)}. If the guest is leaving now, press Check out.` };
  }
  return { mode: "shorten", nightsOff: daysBetween(p.date, p.checkOutDate), blocker: null };
}
