/**
 * Staff-only guest tag (spec 04 FR-20, client 29 Dec 2026). Pure.
 *
 * A warning outranks a compliment: when two records merge, or when staff decide
 * how loudly to show the tag, DO_NOT_BOOK > CAUTION > VIP > REGULAR.
 */
export const STAFF_TAGS = ["VIP", "REGULAR", "CAUTION", "DO_NOT_BOOK"] as const;
export type StaffTag = (typeof STAFF_TAGS)[number];

export const STAFF_TAG_LABEL: Record<StaffTag, string> = {
  VIP: "VIP",
  REGULAR: "Regular guest",
  CAUTION: "Caution",
  DO_NOT_BOOK: "Do not book",
};

const RANK: Record<StaffTag, number> = { REGULAR: 1, VIP: 2, CAUTION: 3, DO_NOT_BOOK: 4 };

/** The tag a merged guest keeps: the stronger of the two (a warning is never lost in a merge). */
export function mergeStaffTag(a: StaffTag | null, b: StaffTag | null): StaffTag | null {
  if (!a) return b;
  if (!b) return a;
  return RANK[a] >= RANK[b] ? a : b;
}

/** A tag that should stop reception and make them read the remarks before booking or checking in. */
export function isWarningTag(tag: StaffTag | null | undefined): boolean {
  return tag === "CAUTION" || tag === "DO_NOT_BOOK";
}
