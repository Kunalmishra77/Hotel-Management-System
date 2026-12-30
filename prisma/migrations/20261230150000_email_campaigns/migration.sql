-- 12 FR-33..37: mass email via Amazon SES (client 29 Dec 2026, point 7).
-- Additive only: nullable / defaulted columns + one index.
ALTER TABLE "Campaign" ADD COLUMN "name" TEXT;
ALTER TABLE "Campaign" ADD COLUMN "subject" TEXT;
ALTER TABLE "Campaign" ADD COLUMN "propertyId" TEXT;
ALTER TABLE "Campaign" ADD COLUMN "recipientCount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Campaign" ADD COLUMN "skippedCount" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "MessageLog" ADD COLUMN "campaignId" TEXT;
CREATE INDEX "MessageLog_campaignId_idx" ON "MessageLog"("campaignId");
