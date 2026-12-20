/**
 * Bookings list Room / Room type filters (spec 03 FR-BF-1, T-60 — client 20 Dec
 * 2026): reception types a room the way they say it ("3f3", "GF 1") and gets that
 * room's bookings; the room type comes through the URL as a category name.
 */
import { describe, expect, it } from "vitest";
import { matchRoomIds, parseFinderParams, roomKey } from "@/features/reservations/domain/finder";

const ROOMS = [
  { id: "gf1", number: "GF-1" }, { id: "gf10", number: "GF-10" }, { id: "gf3", number: "GF-3" },
  { id: "3f3", number: "3F-3" }, { id: "2f2", number: "2F-2" },
];

describe("roomKey / matchRoomIds", () => {
  it("ignores case, spaces, hyphens", () => {
    expect(roomKey("3F-3")).toBe("3f3");
    expect(roomKey(" gf 1 ")).toBe("gf1");
  });
  it("typed variants find the room", () => {
    expect(matchRoomIds(ROOMS, "3f3")).toEqual(["3f3"]);
    expect(matchRoomIds(ROOMS, "3F-3")).toEqual(["3f3"]);
    expect(matchRoomIds(ROOMS, "gf 3")).toEqual(["gf3"]);
  });
  it("an exact room never also pulls a longer number (GF-1 is not GF-10)", () => {
    expect(matchRoomIds(ROOMS, "GF-1")).toEqual(["gf1"]);
  });
  it("partial text falls back to contains (a floor)", () => {
    expect(matchRoomIds(ROOMS, "gf")).toEqual(["gf1", "gf10", "gf3"]);
  });
  it("unknown room matches nothing; blank matches nothing", () => {
    expect(matchRoomIds(ROOMS, "9Z-9")).toEqual([]);
    expect(matchRoomIds(ROOMS, " - ")).toEqual([]);
  });
});

describe("parseFinderParams room filters", () => {
  it("reads room + rtype alongside the date filter", () => {
    const p = parseFinderParams({ room: " 3F-3 ", rtype: "Attached Bath", bdate: "arrival", bfrom: "2026-12-14", bto: "2026-12-20" }, { prop: "p1" });
    expect(p).toMatchObject({ room: "3F-3", roomType: "Attached Bath", from: "2026-12-14", to: "2026-12-20" });
  });
  it("blank values mean no filter", () => {
    expect(parseFinderParams({ room: "  ", rtype: "" }, { prop: "p1" })).toMatchObject({ room: null, roomType: null });
  });
});
