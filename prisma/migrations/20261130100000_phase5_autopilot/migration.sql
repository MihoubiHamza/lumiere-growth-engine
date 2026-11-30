-- Phase 5 (M2): follow-up autopilot (simulated only). Additive only.

-- AlterEnum
ALTER TYPE "EnrollmentStatus" ADD VALUE IF NOT EXISTS 'PAUSED';
ALTER TYPE "OutreachEventType" ADD VALUE IF NOT EXISTS 'PAUSED';
ALTER TYPE "OutreachEventType" ADD VALUE IF NOT EXISTS 'RESUMED';

-- AlterTable
ALTER TABLE "Campaign" ADD COLUMN "autoSend" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "dailyCap" INTEGER NOT NULL DEFAULT 20;

ALTER TABLE "CampaignEnrollment" ADD COLUMN "pausedAt" TIMESTAMP(3),
ADD COLUMN "pauseReason" TEXT;

ALTER TABLE "OutreachMessage" ADD COLUMN "approvedContentHash" TEXT,
ADD COLUMN "autoSent" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE INDEX "OutreachMessage_status_scheduledFor_idx" ON "OutreachMessage"("status", "scheduledFor");
