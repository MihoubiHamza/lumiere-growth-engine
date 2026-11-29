-- Phase 4: reply inbox. Additive only: new tables, enum values and nullable columns.

-- CreateEnum
CREATE TYPE "ConversationStatus" AS ENUM ('NEW', 'NEEDS_REPLY', 'WAITING', 'CLOSED');

-- CreateEnum
CREATE TYPE "ReplyCategory" AS ENUM ('INTERESTED', 'QUESTION', 'OBJECTION', 'NOT_INTERESTED', 'UNSUBSCRIBE', 'OUT_OF_OFFICE', 'OTHER');

-- CreateEnum
CREATE TYPE "MatchMethod" AS ENUM ('REFERENCE', 'THREAD', 'EMAIL', 'MANUAL', 'NONE');

-- CreateEnum
CREATE TYPE "TaskPriority" AS ENUM ('LOW', 'NORMAL', 'HIGH');

-- CreateEnum
CREATE TYPE "DraftStatus" AS ENUM ('DRAFT', 'DISCARDED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "ActivityType" ADD VALUE 'CONVERSATION_CLASSIFIED';
ALTER TYPE "ActivityType" ADD VALUE 'CONVERSATION_LINKED';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "OutreachEventType" ADD VALUE 'INBOUND_RECEIVED';
ALTER TYPE "OutreachEventType" ADD VALUE 'CLASSIFIED';
ALTER TYPE "OutreachEventType" ADD VALUE 'CONVERSATION_LINKED';

-- AlterTable
ALTER TABLE "Note" ADD COLUMN     "conversationId" TEXT;

-- AlterTable
ALTER TABLE "OutreachEvent" ADD COLUMN     "conversationId" TEXT;

-- AlterTable
ALTER TABLE "Reminder" ADD COLUMN     "conversationId" TEXT,
ADD COLUMN     "priority" "TaskPriority" NOT NULL DEFAULT 'NORMAL';

-- CreateTable
CREATE TABLE "Conversation" (
    "id" TEXT NOT NULL,
    "businessId" TEXT,
    "contactId" TEXT,
    "email" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "campaignId" TEXT,
    "status" "ConversationStatus" NOT NULL DEFAULT 'NEW',
    "classification" "ReplyCategory",
    "classificationNote" TEXT,
    "classifiedAt" TIMESTAMP(3),
    "classifiedById" TEXT,
    "suggestedAction" TEXT,
    "unread" BOOLEAN NOT NULL DEFAULT true,
    "archivedAt" TIMESTAMP(3),
    "lastMessageAt" TIMESTAMP(3) NOT NULL,
    "lastInboundAt" TIMESTAMP(3),
    "lastPreview" TEXT NOT NULL DEFAULT '',
    "unmatchedReason" TEXT,
    "simulated" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Conversation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InboundMessage" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "providerMessageId" TEXT NOT NULL,
    "messageRef" TEXT,
    "inReplyTo" TEXT,
    "threadRef" TEXT,
    "fromEmail" TEXT NOT NULL,
    "toEmail" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL,
    "simulated" BOOLEAN NOT NULL DEFAULT true,
    "matchMethod" "MatchMethod" NOT NULL,
    "matchDetail" TEXT,
    "relatedMessageId" TEXT,
    "classification" "ReplyCategory",
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InboundMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReplyDraft" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "inReplyToId" TEXT,
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "status" "DraftStatus" NOT NULL DEFAULT 'DRAFT',
    "createdById" TEXT NOT NULL,
    "discardedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ReplyDraft_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Conversation_archivedAt_lastMessageAt_idx" ON "Conversation"("archivedAt", "lastMessageAt");

-- CreateIndex
CREATE INDEX "Conversation_email_idx" ON "Conversation"("email");

-- CreateIndex
CREATE INDEX "Conversation_classification_idx" ON "Conversation"("classification");

-- CreateIndex
CREATE INDEX "Conversation_status_idx" ON "Conversation"("status");

-- CreateIndex
CREATE UNIQUE INDEX "Conversation_businessId_email_key" ON "Conversation"("businessId", "email");

-- CreateIndex
CREATE INDEX "InboundMessage_conversationId_receivedAt_idx" ON "InboundMessage"("conversationId", "receivedAt");

-- CreateIndex
CREATE INDEX "InboundMessage_messageRef_idx" ON "InboundMessage"("messageRef");

-- CreateIndex
CREATE INDEX "InboundMessage_threadRef_idx" ON "InboundMessage"("threadRef");

-- CreateIndex
CREATE UNIQUE INDEX "InboundMessage_provider_providerMessageId_key" ON "InboundMessage"("provider", "providerMessageId");

-- CreateIndex
CREATE INDEX "ReplyDraft_conversationId_status_idx" ON "ReplyDraft"("conversationId", "status");

-- CreateIndex
CREATE INDEX "Note_conversationId_idx" ON "Note"("conversationId");

-- CreateIndex
CREATE INDEX "OutreachEvent_conversationId_idx" ON "OutreachEvent"("conversationId");

-- CreateIndex
CREATE INDEX "Reminder_conversationId_idx" ON "Reminder"("conversationId");

-- AddForeignKey
ALTER TABLE "Note" ADD CONSTRAINT "Note_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Reminder" ADD CONSTRAINT "Reminder_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OutreachEvent" ADD CONSTRAINT "OutreachEvent_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Conversation" ADD CONSTRAINT "Conversation_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Conversation" ADD CONSTRAINT "Conversation_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Conversation" ADD CONSTRAINT "Conversation_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InboundMessage" ADD CONSTRAINT "InboundMessage_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InboundMessage" ADD CONSTRAINT "InboundMessage_relatedMessageId_fkey" FOREIGN KEY ("relatedMessageId") REFERENCES "OutreachMessage"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReplyDraft" ADD CONSTRAINT "ReplyDraft_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReplyDraft" ADD CONSTRAINT "ReplyDraft_inReplyToId_fkey" FOREIGN KEY ("inReplyToId") REFERENCES "InboundMessage"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ─── Inbound messages are a record of what arrived ──────────────────────
-- They can't be deleted, and only their classification can change. Linking an
-- unmatched conversation updates the conversation, never the messages.
CREATE OR REPLACE FUNCTION inbound_message_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'InboundMessage history cannot be deleted';
  END IF;
  IF (NEW."id", NEW."conversationId", NEW."provider", NEW."providerMessageId", NEW."messageRef", NEW."inReplyTo", NEW."threadRef",
      NEW."fromEmail", NEW."toEmail", NEW."subject", NEW."body", NEW."receivedAt", NEW."simulated", NEW."matchMethod", NEW."matchDetail",
      NEW."relatedMessageId", NEW."createdAt")
     IS DISTINCT FROM
     (OLD."id", OLD."conversationId", OLD."provider", OLD."providerMessageId", OLD."messageRef", OLD."inReplyTo", OLD."threadRef",
      OLD."fromEmail", OLD."toEmail", OLD."subject", OLD."body", OLD."receivedAt", OLD."simulated", OLD."matchMethod", OLD."matchDetail",
      OLD."relatedMessageId", OLD."createdAt") THEN
    RAISE EXCEPTION 'An inbound message cannot be changed (only its classification can be set)';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER inbound_message_no_delete_or_edit
  BEFORE UPDATE OR DELETE ON "InboundMessage"
  FOR EACH ROW EXECUTE FUNCTION inbound_message_guard();
