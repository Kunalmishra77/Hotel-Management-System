-- 12 FR-26..31: WhatsApp inbox + auto-reply settings.
CREATE TABLE IF NOT EXISTS "WhatsAppConversation" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "propertyId" TEXT,
    "guestId" TEXT,
    "phoneEnc" TEXT NOT NULL,
    "phoneHash" TEXT NOT NULL,
    "profileNameEnc" TEXT,
    "lastInboundAt" TIMESTAMP(3),
    "lastMessageAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastAutoReplyAt" TIMESTAMP(3),
    "lastStaffReplyAt" TIMESTAMP(3),
    "unreadCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "WhatsAppConversation_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "WhatsAppConversation_orgId_phoneHash_key" ON "WhatsAppConversation"("orgId", "phoneHash");
CREATE INDEX IF NOT EXISTS "WhatsAppConversation_orgId_lastMessageAt_idx" ON "WhatsAppConversation"("orgId", "lastMessageAt");
CREATE INDEX IF NOT EXISTS "WhatsAppConversation_guestId_idx" ON "WhatsAppConversation"("guestId");

CREATE TABLE IF NOT EXISTS "WhatsAppMessage" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "bodyEnc" TEXT NOT NULL,
    "providerMessageId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'RECEIVED',
    "autoReply" BOOLEAN NOT NULL DEFAULT false,
    "sentById" TEXT,
    "sentByName" TEXT,
    "messageLogId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "WhatsAppMessage_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "WhatsAppMessage_providerMessageId_key" ON "WhatsAppMessage"("providerMessageId");
CREATE UNIQUE INDEX IF NOT EXISTS "WhatsAppMessage_messageLogId_key" ON "WhatsAppMessage"("messageLogId");
CREATE INDEX IF NOT EXISTS "WhatsAppMessage_conversationId_createdAt_idx" ON "WhatsAppMessage"("conversationId", "createdAt");

CREATE TABLE IF NOT EXISTS "WhatsAppSettings" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "officeOpen" TEXT NOT NULL DEFAULT '09:00',
    "officeClose" TEXT NOT NULL DEFAULT '21:00',
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Kolkata',
    "inHoursText" TEXT NOT NULL,
    "afterHoursText" TEXT NOT NULL,
    "cooldownHours" INTEGER NOT NULL DEFAULT 12,
    "updatedById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "WhatsAppSettings_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "WhatsAppSettings_orgId_key" ON "WhatsAppSettings"("orgId");

DO $$ BEGIN
  ALTER TABLE "WhatsAppConversation" ADD CONSTRAINT "WhatsAppConversation_guestId_fkey"
    FOREIGN KEY ("guestId") REFERENCES "Guest"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "WhatsAppMessage" ADD CONSTRAINT "WhatsAppMessage_conversationId_fkey"
    FOREIGN KEY ("conversationId") REFERENCES "WhatsAppConversation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
