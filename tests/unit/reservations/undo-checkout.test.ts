import { describe, expect, it } from "vitest";
import { canUndoCheckOut } from "@/features/reservations/domain/transitions";

describe("canUndoCheckOut (spec 03 FR-UC-1)", () => {
  const now = new Date("2026-12-13T06:00:00.000Z");
  it("allows a check-out from the last 24 hours", () => {
    expect(canUndoCheckOut("CHECKED_OUT", new Date("2026-12-13T05:00:00.000Z"), now)).toBe(true);
  });
  it("refuses an older check-out, a stay not checked out, or a missing time", () => {
    expect(canUndoCheckOut("CHECKED_OUT", new Date("2026-12-12T05:00:00.000Z"), now)).toBe(false);
    expect(canUndoCheckOut("IN_HOUSE", new Date("2026-12-13T05:00:00.000Z"), now)).toBe(false);
    expect(canUndoCheckOut("CHECKED_OUT", null, now)).toBe(false);
  });
});
