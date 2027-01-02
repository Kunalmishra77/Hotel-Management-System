/** One "New check-out date" both ways (spec 03 FR-SH-2, T-SH-2 — client 2 Jan 2027). */
import { describe, expect, it } from "vitest";
import { checkOutChange, earliestCheckOut } from "@/features/reservations/domain/checkout-change";

const stay = { inHouse: true, checkInDate: "2026-12-26", checkOutDate: "2027-03-03", today: "2027-01-02" };

describe("checkOutChange", () => {
  it("an in-house guest leaving early can move the check-out to a date ahead of today", () => {
    expect(checkOutChange({ ...stay, date: "2027-01-03" })).toMatchObject({ mode: "shorten", nightsOff: 59, blocker: null });
  });
  it("today itself is allowed (guest leaves today)", () => {
    expect(checkOutChange({ ...stay, date: "2027-01-02" })).toMatchObject({ mode: "shorten", nightsOff: 60 });
  });
  it("a date before today is refused", () => {
    const r = checkOutChange({ ...stay, date: "2027-01-01" });
    expect(r.mode).toBe("none");
    expect(r.blocker).toMatch(/can't be before 2 Jan/);
  });
  it("never before the first night, even when check-in is today", () => {
    const r = checkOutChange({ ...stay, checkInDate: "2027-01-02", date: "2027-01-02" });
    expect(r.mode).toBe("none");
  });
  it("a later date extends", () => {
    expect(checkOutChange({ ...stay, date: "2027-03-05" })).toMatchObject({ mode: "extend", nights: 2 });
  });
  it("the same date does nothing", () => {
    expect(checkOutChange({ ...stay, date: "2027-03-03" }).mode).toBe("none");
  });
  it("a not-yet-arrived booking only extends here", () => {
    const r = checkOutChange({ ...stay, inHouse: false, date: "2027-01-05" });
    expect(r.mode).toBe("none");
    expect(r.blocker).toMatch(/Edit dates/);
  });
  it("empty date asks for one", () => {
    expect(checkOutChange({ ...stay, date: "" }).blocker).toMatch(/Pick/);
  });
});

describe("earliestCheckOut", () => {
  it("is today for an in-house stay", () => expect(earliestCheckOut(stay)).toBe("2027-01-02"));
  it("is the day after check-in when the guest arrived today", () => expect(earliestCheckOut({ ...stay, checkInDate: "2027-01-02" })).toBe("2027-01-03"));
  it("is the booked check-out when that already passed (overdue)", () => expect(earliestCheckOut({ ...stay, checkOutDate: "2026-12-31" })).toBe("2026-12-31"));
  it("is the booked check-out for a future booking", () => expect(earliestCheckOut({ ...stay, inHouse: false })).toBe("2027-03-03"));
});
