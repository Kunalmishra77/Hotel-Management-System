-- The day the guest paid the booking advance (client, 10 Dec 2026). Check-in dates
-- the advance folio payment to it. Null = the booking day (old rows unchanged).
ALTER TABLE "Reservation" ADD COLUMN IF NOT EXISTS "advanceReceivedOn" DATE;
