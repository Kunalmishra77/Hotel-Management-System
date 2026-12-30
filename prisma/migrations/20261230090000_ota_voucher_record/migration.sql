-- 03 FR-OV-4..6: OTA voucher PDF attached to a booking (insert-only).
CREATE TABLE IF NOT EXISTS "OtaVoucherRecord" (
    "id" TEXT NOT NULL,
    "propertyId" TEXT NOT NULL,
    "reservationId" TEXT NOT NULL,
    "source" "BookingSource" NOT NULL,
    "channelRef" TEXT NOT NULL,
    "bookedVia" TEXT,
    "grossPaise" BIGINT NOT NULL,
    "roomChargesPaise" BIGINT NOT NULL,
    "taxPaise" BIGINT NOT NULL,
    "commissionPaise" BIGINT,
    "gstOnCommissionPaise" BIGINT,
    "tcsPaise" BIGINT,
    "tdsPaise" BIGINT,
    "payablePaise" BIGINT,
    "customerName" TEXT,
    "customerAddress" TEXT,
    "customerGstin" TEXT,
    "pdfObjectKey" TEXT NOT NULL,
    "pdfChecksum" TEXT NOT NULL,
    "uploadedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OtaVoucherRecord_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "OtaVoucherRecord_amounts_nonneg" CHECK ("grossPaise" >= 0 AND "roomChargesPaise" >= 0 AND "taxPaise" >= 0)
);
CREATE INDEX IF NOT EXISTS "OtaVoucherRecord_reservationId_createdAt_idx" ON "OtaVoucherRecord"("reservationId", "createdAt");
CREATE INDEX IF NOT EXISTS "OtaVoucherRecord_propertyId_idx" ON "OtaVoucherRecord"("propertyId");
CREATE INDEX IF NOT EXISTS "OtaVoucherRecord_channelRef_idx" ON "OtaVoucherRecord"("channelRef");
DO $$ BEGIN
  ALTER TABLE "OtaVoucherRecord" ADD CONSTRAINT "OtaVoucherRecord_reservationId_fkey"
    FOREIGN KEY ("reservationId") REFERENCES "Reservation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
