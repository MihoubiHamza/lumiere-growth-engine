-- Phase 5 (M1): Calls & Visits log. Additive only: three activity types and an index.

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "ActivityType" ADD VALUE IF NOT EXISTS 'CALL_LOGGED';
ALTER TYPE "ActivityType" ADD VALUE IF NOT EXISTS 'VISIT_LOGGED';
ALTER TYPE "ActivityType" ADD VALUE IF NOT EXISTS 'MESSAGE_LOGGED';

-- CreateIndex
CREATE INDEX "Activity_type_createdAt_idx" ON "Activity"("type", "createdAt");
