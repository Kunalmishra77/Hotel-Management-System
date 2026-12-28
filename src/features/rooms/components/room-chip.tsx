/**
 * A single room on the board — 02 T-14 (AC-10).
 *
 * design.md draws these as coloured chips: 101🟢 102🔴 103🟡 …
 * Colours come from the ONE status map in ui-foundation.md — vacant green,
 * occupied dark red, reserved blue, housekeeping dark yellow, maintenance violet,
 * and an occupied room due out today light yellow (client, 13 Dec 2026) — never
 * an ad-hoc colour.
 *
 * Colour is never the only signal (WCAG 1.4.1): each chip carries the status in
 * its accessible name, and a blocked room shows a visible marker.
 */
import type { RoomStatus } from "@prisma/client";
import { cn } from "@/lib/utils";
import type { BoardRoom } from "../queries";

export const STATUS_LABEL: Record<RoomStatus, string> = {
  VACANT: "Vacant",
  OCCUPIED: "Occupied",
  RESERVED: "Reserved",
  HOUSEKEEPING: "Housekeeping",
  UNDER_MAINTENANCE: "Under maintenance",
};

const STATUS_CLASS: Record<RoomStatus, string> = {
  // Stronger fills than the other states: the client reads these as "dark" green / red.
  VACANT: "bg-status-vacant/25 text-status-vacant border-status-vacant/70",
  OCCUPIED: "bg-status-occupied/25 text-status-occupied border-status-occupied/70",
  RESERVED: "bg-status-reserved/15 text-status-reserved border-status-reserved/40",
  HOUSEKEEPING: "bg-status-housekeeping/30 text-status-housekeeping border-status-housekeeping/80",
  UNDER_MAINTENANCE:
    "bg-status-maintenance/15 text-status-maintenance border-status-maintenance/40",
};

/** An occupied room whose guest checks out today ("due out") — LIGHT yellow; once
 *  checked out it turns Housekeeping dark yellow, then dark green when clean
 *  (client, 13 Dec 2026). */
const DEPARTING_CLASS = "bg-yellow-100 text-yellow-900 border-yellow-300 dark:bg-yellow-200/10 dark:text-yellow-100 dark:border-yellow-200/40";
export const departsToday = (room: BoardRoom): boolean => room.status === "OCCUPIED" && room.departingToday;

/** "30 Oct" from yyyy-mm-dd. */
export const shortDate = (ymd: string) =>
  new Date(`${ymd}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });

/** One line under the room number: who / until when / next booking. */
export function roomLine(room: BoardRoom): string | null {
  if (room.status === "OCCUPIED" && room.booking) {
    const who = room.booking.guestName?.split(/\s+/)[0] ?? "Guest";
    return room.departingToday ? `${who} · leaves today` : `${who} · till ${shortDate(room.booking.until)}`;
  }
  if (room.status === "RESERVED" && room.booking) return `${room.booking.guestName?.split(/\s+/)[0] ?? "Guest"} · arriving`;
  if (room.next) return `free till ${shortDate(room.next.from)}`;
  return room.status === "VACANT" ? "free" : null;
}

export function RoomChip({
  room,
  onSelect,
}: {
  room: BoardRoom;
  onSelect: (room: BoardRoom) => void;
}) {
  const line = roomLine(room);
  return (
    <button
      type="button"
      onClick={() => onSelect(room)}
      data-testid={`room-chip-${room.number}`}
      data-status={room.status}
      data-departing={departsToday(room) ? "true" : undefined}
      aria-label={`Room ${room.number}, ${room.categoryName}, ${departsToday(room) ? "Due out today" : STATUS_LABEL[room.status]}${
        room.blockedToday ? ", blocked" : ""
      }${line ? `, ${line}` : ""}${room.notCheckedOut ? ", previous guest not checked out" : ""}`}
      className={cn(
        "relative flex min-h-touch w-full flex-col items-start justify-center gap-0.5",
        "rounded-md border px-2.5 py-2 text-left text-sm font-semibold transition-colors",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        departsToday(room) ? DEPARTING_CLASS : STATUS_CLASS[room.status],
      )}
    >
      <span className="flex w-full items-baseline justify-between gap-2">
        <span className="whitespace-nowrap tabular-nums">{room.number}</span>
        {/* Redundant text label — never colour alone (WCAG 1.4.1). Short, so a
            narrow chip never breaks the room number onto two lines. */}
        <span className="truncate whitespace-nowrap text-[10px] font-normal opacity-80">{departsToday(room) ? "Due out" : STATUS_LABEL[room.status]}</span>
      </span>
      {line && <span className="w-full truncate text-[11px] font-normal text-foreground/80">{line}</span>}
      {room.notCheckedOut && (
        <span className="w-full truncate text-[10px] font-medium text-amber-700 dark:text-amber-300" data-testid={`room-not-checked-out-${room.number}`}>
          ⚠ {room.notCheckedOut.guestName?.split(/\s+/)[0] ?? "Previous guest"} not checked out
        </span>
      )}
      {room.blockedToday && (
        <span
          aria-hidden="true"
          title="Blocked"
          className="absolute right-1 top-1 size-1.5 rounded-full bg-status-maintenance"
        />
      )}
    </button>
  );
}

/** The legend beneath the grid — the same single colour map. */
export function StatusLegend({ counts }: { counts: Record<RoomStatus, number> }) {
  const order: RoomStatus[] = [
    "VACANT",
    "OCCUPIED",
    "RESERVED",
    "HOUSEKEEPING",
    "UNDER_MAINTENANCE",
  ];

  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {order.map((status) => (
        <li key={status} className="flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className={cn("size-2 rounded-full", STATUS_CLASS[status].split(" ")[0])}
          />
          {STATUS_LABEL[status]}
          <span className="font-medium text-foreground tabular-nums">{counts[status]}</span>
        </li>
      ))}
      <li className="flex items-center gap-1.5">
        <span aria-hidden="true" className="size-2 rounded-full border border-yellow-400 bg-yellow-100" />
        Due out today
      </li>
    </ul>
  );
}
