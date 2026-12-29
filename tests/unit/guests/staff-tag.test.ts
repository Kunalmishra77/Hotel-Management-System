import { describe, expect, it } from "vitest";
import { isWarningTag, mergeStaffTag } from "@/features/guests/domain/staff-tag";

describe("guest staff tag (04 FR-20)", () => {
  it("a merge keeps the stronger tag — a warning is never lost", () => {
    expect(mergeStaffTag("VIP", "DO_NOT_BOOK")).toBe("DO_NOT_BOOK");
    expect(mergeStaffTag("CAUTION", "VIP")).toBe("CAUTION");
    expect(mergeStaffTag("REGULAR", "VIP")).toBe("VIP");
    expect(mergeStaffTag(null, "REGULAR")).toBe("REGULAR");
    expect(mergeStaffTag("VIP", null)).toBe("VIP");
    expect(mergeStaffTag(null, null)).toBeNull();
  });
  it("only Caution and Do-not-book are warnings", () => {
    expect([isWarningTag("CAUTION"), isWarningTag("DO_NOT_BOOK"), isWarningTag("VIP"), isWarningTag("REGULAR"), isWarningTag(null)]).toEqual([true, true, false, false, false]);
  });
});
