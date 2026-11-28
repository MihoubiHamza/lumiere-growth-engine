-- Phase 3 hardening (acceptance audit). Additive only: no table, column or row is
-- deleted. Existing records, history and audit trails are preserved.
-- The enum and column steps are re-runnable (IF NOT EXISTS) so a partly applied
-- run can be resumed safely.

-- ─── New enum values (not used elsewhere in this migration) ─────────────
ALTER TYPE "MessageStatus" ADD VALUE IF NOT EXISTS 'SENDING';
ALTER TYPE "OutreachEventType" ADD VALUE IF NOT EXISTS 'APPROVAL_REVOKED';
ALTER TYPE "SuppressionReason" ADD VALUE IF NOT EXISTS 'REPLIED';

-- ─── New columns ────────────────────────────────────────────────────────
ALTER TABLE "CampaignEnrollment" ADD COLUMN IF NOT EXISTS "emailNormalized" TEXT;

ALTER TABLE "ContactEligibilityReview" ADD COLUMN IF NOT EXISTS "condition" TEXT NOT NULL DEFAULT 'legal_basis',
ALTER COLUMN "contactId" DROP NOT NULL;

ALTER TABLE "OutreachMessage" ADD COLUMN IF NOT EXISTS "approvedSenderHash" TEXT,
ADD COLUMN IF NOT EXISTS "approvedToEmail" TEXT,
ADD COLUMN IF NOT EXISTS "idempotencyKey" TEXT,
ADD COLUMN IF NOT EXISTS "lastSendError" TEXT,
ADD COLUMN IF NOT EXISTS "legacyFooter" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN IF NOT EXISTS "sendAttempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN IF NOT EXISTS "sendingStartedAt" TIMESTAMP(3);

-- ─── Backfill existing rows ─────────────────────────────────────────────
-- Messages drafted before this change carry the footer inside the body: they
-- must be refreshed or re-drafted before approval (enforced in code).
-- (Only rows that exist before this migration: no message has an idempotency key yet.)
UPDATE "OutreachMessage" SET "legacyFooter" = true WHERE "idempotencyKey" IS NULL;
-- A stable idempotency key per message (for any future provider).
UPDATE "OutreachMessage" SET "idempotencyKey" = 'lge-msg-' || "id" WHERE "idempotencyKey" IS NULL;

-- Links to contacts that no longer exist become NULL before the foreign keys are added.
UPDATE "CampaignEnrollment" e SET "contactId" = NULL
WHERE "contactId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "Contact" c WHERE c."id" = e."contactId");
UPDATE "OutreachMessage" m SET "contactId" = NULL
WHERE "contactId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "Contact" c WHERE c."id" = m."contactId");
UPDATE "ContactEligibilityReview" r SET "contactId" = NULL
WHERE "contactId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "Contact" c WHERE c."id" = r."contactId");

-- Recipient address per enrolment (trimmed, lower-case: the same rule as normalizeEmail).
UPDATE "CampaignEnrollment" e SET "emailNormalized" = lower(trim(c."value"))
FROM "Contact" c WHERE c."id" = e."contactId" AND c."type" = 'EMAIL';

-- Existing duplicates (two enrolments with one address in one campaign): the
-- earliest keeps the address; later ones are excluded, their unsent messages
-- cancelled, and both actions recorded as events. Nothing is deleted.
WITH ranked AS (
  SELECT "id", "campaignId", "businessId", "status",
         row_number() OVER (PARTITION BY "campaignId", "emailNormalized" ORDER BY "createdAt", "id") AS rn
  FROM "CampaignEnrollment" WHERE "emailNormalized" IS NOT NULL
), dup AS (SELECT * FROM ranked WHERE rn > 1)
INSERT INTO "OutreachEvent" ("id", "type", "campaignId", "messageId", "enrollmentId", "businessId", "simulated", "summary")
SELECT gen_random_uuid()::text, 'CANCELLED', m."campaignId", m."id", m."enrollmentId", m."businessId", false,
       'Cancelled by migration: another recipient in this campaign has the same address'
FROM "OutreachMessage" m JOIN dup d ON d."id" = m."enrollmentId"
WHERE m."status" IN ('DRAFT', 'APPROVED');

WITH ranked AS (
  SELECT "id", "campaignId", "businessId", "status",
         row_number() OVER (PARTITION BY "campaignId", "emailNormalized" ORDER BY "createdAt", "id") AS rn
  FROM "CampaignEnrollment" WHERE "emailNormalized" IS NOT NULL
), dup AS (SELECT * FROM ranked WHERE rn > 1)
UPDATE "OutreachMessage" m SET "status" = 'CANCELLED'
FROM dup d WHERE d."id" = m."enrollmentId" AND m."status" IN ('DRAFT', 'APPROVED');

WITH ranked AS (
  SELECT "id", "campaignId", "businessId", "status",
         row_number() OVER (PARTITION BY "campaignId", "emailNormalized" ORDER BY "createdAt", "id") AS rn
  FROM "CampaignEnrollment" WHERE "emailNormalized" IS NOT NULL
), dup AS (SELECT * FROM ranked WHERE rn > 1)
INSERT INTO "OutreachEvent" ("id", "type", "campaignId", "enrollmentId", "businessId", "simulated", "summary")
SELECT gen_random_uuid()::text, 'EXCLUDED', d."campaignId", d."id", d."businessId", false,
       'Excluded by migration: another recipient in this campaign has the same address'
FROM dup d WHERE d."status" = 'ACTIVE';

-- Last, because it removes the duplicates' addresses (the CTE above reads them).
WITH ranked AS (
  SELECT "id", "campaignId", "businessId", "status",
         row_number() OVER (PARTITION BY "campaignId", "emailNormalized" ORDER BY "createdAt", "id") AS rn
  FROM "CampaignEnrollment" WHERE "emailNormalized" IS NOT NULL
), dup AS (SELECT * FROM ranked WHERE rn > 1)
UPDATE "CampaignEnrollment" e SET
  "status" = CASE WHEN e."status" = 'ACTIVE' THEN 'EXCLUDED'::"EnrollmentStatus" ELSE e."status" END,
  "excludedReason" = CASE WHEN e."status" = 'ACTIVE' THEN 'Same address as another recipient in this campaign' ELSE e."excludedReason" END,
  "emailNormalized" = NULL
FROM dup d WHERE d."id" = e."id";

-- ─── Indexes ────────────────────────────────────────────────────────────
CREATE INDEX "CampaignEnrollment_emailNormalized_idx" ON "CampaignEnrollment"("emailNormalized");
-- One address per campaign (NULL = no address; NULLs never collide).
CREATE UNIQUE INDEX "CampaignEnrollment_campaignId_emailNormalized_key" ON "CampaignEnrollment"("campaignId", "emailNormalized");
CREATE UNIQUE INDEX "OutreachMessage_idempotencyKey_key" ON "OutreachMessage"("idempotencyKey");

-- ─── Foreign keys (businesses are never hard-deleted; contacts may be) ──
ALTER TABLE "SuppressionEntry" ADD CONSTRAINT "SuppressionEntry_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CampaignEnrollment" ADD CONSTRAINT "CampaignEnrollment_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CampaignEnrollment" ADD CONSTRAINT "CampaignEnrollment_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ContactEligibilityReview" ADD CONSTRAINT "ContactEligibilityReview_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ContactEligibilityReview" ADD CONSTRAINT "ContactEligibilityReview_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ContactEligibilityReview" ADD CONSTRAINT "ContactEligibilityReview_policyId_fkey" FOREIGN KEY ("policyId") REFERENCES "OutreachPolicy"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OutreachMessage" ADD CONSTRAINT "OutreachMessage_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OutreachMessage" ADD CONSTRAINT "OutreachMessage_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "OutreachEvent" ADD CONSTRAINT "OutreachEvent_enrollmentId_fkey" FOREIGN KEY ("enrollmentId") REFERENCES "CampaignEnrollment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OutreachEvent" ADD CONSTRAINT "OutreachEvent_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ─── Suppression history is protected ───────────────────────────────────
-- Rows can't be deleted. The only allowed change is lifting a liftable entry
-- (MANUAL or REPLIED) that isn't lifted yet, with who, when and why. Every
-- other column is frozen. The audited liftSuppression() is the only code path.
-- (TRUNCATE is not covered, as for AuditLog; the app never truncates.)
CREATE OR REPLACE FUNCTION suppression_entry_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'SuppressionEntry history cannot be deleted';
  END IF;
  IF OLD."liftedAt" IS NOT NULL THEN
    RAISE EXCEPTION 'A lifted suppression entry cannot be changed';
  END IF;
  IF OLD."reason"::text NOT IN ('MANUAL', 'REPLIED') THEN
    RAISE EXCEPTION 'Only manual blocks and reply holds can be lifted (% entries are permanent)', OLD."reason";
  END IF;
  IF NEW."liftedAt" IS NULL OR NEW."liftedById" IS NULL OR coalesce(length(trim(NEW."liftReason")), 0) < 5 THEN
    RAISE EXCEPTION 'Lifting a suppression entry needs liftedAt, liftedById and a reason';
  END IF;
  IF (NEW."id", NEW."kind", NEW."value", NEW."reason", NEW."source", NEW."note", NEW."businessId", NEW."createdById", NEW."createdAt")
     IS DISTINCT FROM (OLD."id", OLD."kind", OLD."value", OLD."reason", OLD."source", OLD."note", OLD."businessId", OLD."createdById", OLD."createdAt") THEN
    RAISE EXCEPTION 'Only the lift fields of a suppression entry can change';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER suppression_entry_no_delete_or_edit
  BEFORE UPDATE OR DELETE ON "SuppressionEntry"
  FOR EACH ROW EXECUTE FUNCTION suppression_entry_guard();
