-- 12 FR-38: WhatsApp template header / footer / buttons (additive, nullable).
ALTER TABLE "MessageTemplate" ADD COLUMN "waLayout" JSONB;
