/**
 * Reservation state machine — 03 T-7 (FR-11, AC-18).
 *
 * The single authority for legal status changes (design.md § State machine).
 * Any edge not drawn here is rejected — including self-loops (a room move keeps
 * status IN_HOUSE but is a *different* action that never calls this) and
 * "skip-ahead" edges like ENQUIRY→IN_HOUSE or CONFIRMED→CHECKED_OUT.
 *
 *   ENQUIRY   → CONFIRMED (confirm) | CANCELLED (expire/cancel)
 *   CONFIRMED → IN_HOUSE (check-in) | CANCELLED (cancel) | NO_SHOW (night audit)
 *   IN_HOUSE  → CHECKED_OUT (check-out)
 *   CHECKED_OUT / CANCELLED / NO_SHOW → (terminal)
 */
import type { ReservationStatus } from "@prisma/client";

const ALLOWED: Record<ReservationStatus, readonly ReservationStatus[]> = {
  ENQUIRY: ["CONFIRMED", "CANCELLED"],
  CONFIRMED: ["IN_HOUSE", "CANCELLED", "NO_SHOW"],
  IN_HOUSE: ["CHECKED_OUT"],
  CHECKED_OUT: [],
  CANCELLED: [],
  // A no-show can be UNDONE back to CONFIRMED (the guest actually arrived, or the
  // front desk was too busy to check them in) so it can then be checked in.
  NO_SHOW: ["CONFIRMED"],
};

export function canTransition(from: ReservationStatus, to: ReservationStatus): boolean {
  return ALLOWED[from].includes(to);
}

/** How long after a check-out it can still be undone. */
export const UNDO_CHECKOUT_WINDOW_MS = 24 * 3_600_000;

/**
 * Undo a mistaken check-out (client, 13 Dec 2026: "galti se check-out ho gaya, guest
 * ruk raha hai"). Not a lifecycle edge — CHECKED_OUT stays terminal in `ALLOWED` —
 * but an audited correction, allowed only within a day of the check-out, so an old
 * closed stay can never be re-opened.
 */
export function canUndoCheckOut(status: ReservationStatus, checkOutAt: Date | null, now: Date = new Date()): boolean {
  if (status !== "CHECKED_OUT" || !checkOutAt) return false;
  const age = now.getTime() - checkOutAt.getTime();
  return age >= 0 && age <= UNDO_CHECKOUT_WINDOW_MS;
}
