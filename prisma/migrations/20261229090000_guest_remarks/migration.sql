-- Staff-only guest remarks + tag (spec 04 FR-20, client 29 Dec 2026).
DO $$ BEGIN
  CREATE TYPE "GuestStaffTag" AS ENUM ('VIP', 'REGULAR', 'CAUTION', 'DO_NOT_BOOK');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE "Guest" ADD COLUMN IF NOT EXISTS "staffTag" "GuestStaffTag";

CREATE TABLE IF NOT EXISTS "GuestRemark" (
  "id" TEXT NOT NULL,
  "orgId" TEXT NOT NULL,
  "guestId" TEXT NOT NULL,
  "reservationId" TEXT,
  "body" TEXT NOT NULL,
  "createdById" TEXT NOT NULL,
  "createdByName" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "struckAt" TIMESTAMP(3),
  "struckById" TEXT,
  CONSTRAINT "GuestRemark_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "GuestRemark_guestId_fkey" FOREIGN KEY ("guestId") REFERENCES "Guest"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "GuestRemark_orgId_guestId_createdAt_idx" ON "GuestRemark"("orgId", "guestId", "createdAt");
