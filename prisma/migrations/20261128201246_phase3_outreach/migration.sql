-- CreateEnum
CREATE TYPE "PolicyScope" AS ENUM ('DEMO', 'LIVE');

-- CreateEnum
CREATE TYPE "PolicyStatus" AS ENUM ('NOT_REVIEWED', 'REVIEWED');

-- CreateEnum
CREATE TYPE "SuppressionKind" AS ENUM ('EMAIL', 'DOMAIN', 'BUSINESS');

-- CreateEnum
CREATE TYPE "SuppressionReason" AS ENUM ('UNSUBSCRIBED', 'DO_NOT_CONTACT', 'BOUNCED', 'COMPLAINT', 'MANUAL', 'PREVIOUSLY_SUPPRESSED');

-- CreateEnum
CREATE TYPE "CampaignStatus" AS ENUM ('DRAFT', 'READY_FOR_REVIEW', 'ACTIVE', 'PAUSED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "EnrollmentStatus" AS ENUM ('ACTIVE', 'EXCLUDED', 'STOPPED', 'COMPLETED');

-- CreateEnum
CREATE TYPE "EligibilityDecision" AS ENUM ('ELIGIBLE', 'REVIEW_REQUIRED', 'BLOCKED');

-- CreateEnum
CREATE TYPE "MessageStatus" AS ENUM ('DRAFT', 'APPROVED', 'REJECTED', 'SENT', 'CANCELLED', 'FAILED');

-- CreateEnum
CREATE TYPE "OutreachEventType" AS ENUM ('ENROLLED', 'EXCLUDED', 'DRAFTED', 'EDITED', 'APPROVED', 'REJECTED', 'SENT', 'DELIVERED', 'BOUNCED', 'REPLIED', 'UNSUBSCRIBED', 'COMPLAINED', 'FAILED', 'CANCELLED', 'STOPPED', 'CAMPAIGN_STATUS');

-- CreateTable
CREATE TABLE "OutreachPolicy" (
    "id" TEXT NOT NULL,
    "countryCode" CHAR(2) NOT NULL,
    "scope" "PolicyScope" NOT NULL,
    "status" "PolicyStatus" NOT NULL DEFAULT 'NOT_REVIEWED',
    "rules" JSONB NOT NULL,
    "notes" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OutreachPolicy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SuppressionEntry" (
    "id" TEXT NOT NULL,
    "kind" "SuppressionKind" NOT NULL,
    "value" TEXT NOT NULL,
    "reason" "SuppressionReason" NOT NULL,
    "note" TEXT,
    "source" TEXT NOT NULL,
    "businessId" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "liftedAt" TIMESTAMP(3),
    "liftedById" TEXT,
    "liftReason" TEXT,

    CONSTRAINT "SuppressionEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Campaign" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "status" "CampaignStatus" NOT NULL DEFAULT 'DRAFT',
    "countryCode" CHAR(2) NOT NULL DEFAULT 'GB',
    "audienceFilter" JSONB,
    "duplicatedFromId" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "archivedAt" TIMESTAMP(3),

    CONSTRAINT "Campaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SequenceStep" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "delayDays" INTEGER NOT NULL DEFAULT 0,
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SequenceStep_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CampaignEnrollment" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "contactId" TEXT,
    "status" "EnrollmentStatus" NOT NULL DEFAULT 'ACTIVE',
    "stopReason" TEXT,
    "excludedReason" TEXT,
    "eligibility" "EligibilityDecision" NOT NULL,
    "eligibilityDetail" JSONB NOT NULL,
    "enrolledById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CampaignEnrollment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ContactEligibilityReview" (
    "id" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "policyId" TEXT NOT NULL,
    "policyVersion" INTEGER NOT NULL,
    "decision" "EligibilityDecision" NOT NULL,
    "legalBasis" TEXT NOT NULL,
    "notes" TEXT,
    "reviewedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ContactEligibilityReview_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OutreachMessage" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "enrollmentId" TEXT NOT NULL,
    "stepId" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "contactId" TEXT,
    "toEmail" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "personalization" JSONB NOT NULL,
    "warnings" JSONB NOT NULL,
    "editedManually" BOOLEAN NOT NULL DEFAULT false,
    "status" "MessageStatus" NOT NULL DEFAULT 'DRAFT',
    "scheduledFor" TIMESTAMP(3),
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "approvalEligibility" JSONB,
    "rejectedById" TEXT,
    "rejectedAt" TIMESTAMP(3),
    "rejectReason" TEXT,
    "sentAt" TIMESTAMP(3),
    "provider" TEXT,
    "providerMessageId" TEXT,
    "simulated" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OutreachMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OutreachEvent" (
    "id" TEXT NOT NULL,
    "type" "OutreachEventType" NOT NULL,
    "campaignId" TEXT,
    "messageId" TEXT,
    "enrollmentId" TEXT,
    "businessId" TEXT,
    "simulated" BOOLEAN NOT NULL DEFAULT true,
    "provider" TEXT,
    "summary" TEXT NOT NULL,
    "data" JSONB,
    "actorId" TEXT,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OutreachEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "OutreachPolicy_countryCode_scope_key" ON "OutreachPolicy"("countryCode", "scope");

-- CreateIndex
CREATE INDEX "SuppressionEntry_kind_value_idx" ON "SuppressionEntry"("kind", "value");

-- CreateIndex
CREATE INDEX "SuppressionEntry_businessId_idx" ON "SuppressionEntry"("businessId");

-- CreateIndex
CREATE INDEX "Campaign_status_idx" ON "Campaign"("status");

-- CreateIndex
CREATE INDEX "SequenceStep_campaignId_position_idx" ON "SequenceStep"("campaignId", "position");

-- CreateIndex
CREATE INDEX "CampaignEnrollment_businessId_idx" ON "CampaignEnrollment"("businessId");

-- CreateIndex
CREATE UNIQUE INDEX "CampaignEnrollment_campaignId_businessId_key" ON "CampaignEnrollment"("campaignId", "businessId");

-- CreateIndex
CREATE INDEX "ContactEligibilityReview_contactId_policyId_idx" ON "ContactEligibilityReview"("contactId", "policyId");

-- CreateIndex
CREATE INDEX "OutreachMessage_status_idx" ON "OutreachMessage"("status");

-- CreateIndex
CREATE INDEX "OutreachMessage_campaignId_status_idx" ON "OutreachMessage"("campaignId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "OutreachMessage_enrollmentId_stepId_key" ON "OutreachMessage"("enrollmentId", "stepId");

-- CreateIndex
CREATE INDEX "OutreachEvent_campaignId_occurredAt_idx" ON "OutreachEvent"("campaignId", "occurredAt");

-- CreateIndex
CREATE INDEX "OutreachEvent_messageId_idx" ON "OutreachEvent"("messageId");

-- CreateIndex
CREATE INDEX "OutreachEvent_businessId_idx" ON "OutreachEvent"("businessId");

-- AddForeignKey
ALTER TABLE "SequenceStep" ADD CONSTRAINT "SequenceStep_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignEnrollment" ADD CONSTRAINT "CampaignEnrollment_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OutreachMessage" ADD CONSTRAINT "OutreachMessage_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OutreachMessage" ADD CONSTRAINT "OutreachMessage_enrollmentId_fkey" FOREIGN KEY ("enrollmentId") REFERENCES "CampaignEnrollment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OutreachMessage" ADD CONSTRAINT "OutreachMessage_stepId_fkey" FOREIGN KEY ("stepId") REFERENCES "SequenceStep"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OutreachEvent" ADD CONSTRAINT "OutreachEvent_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OutreachEvent" ADD CONSTRAINT "OutreachEvent_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "OutreachMessage"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ─── Append-only outreach history ───────────────────────────────────
-- Outreach events can be inserted but never changed or deleted. The FK to
-- Campaign/OutreachMessage uses ON DELETE SET NULL, which is an UPDATE; those
-- parents are never deleted by the app (campaigns are archived instead).
CREATE OR REPLACE FUNCTION outreach_event_block_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'OutreachEvent is append-only (% blocked)', TG_OP;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER outreach_event_no_update_delete
  BEFORE UPDATE OR DELETE ON "OutreachEvent"
  FOR EACH ROW EXECUTE FUNCTION outreach_event_block_mutation();
