-- Phase 5 (M3a): sales drafts prepared with Claude (sent by the owner himself). Additive only.

-- CreateEnum
CREATE TYPE "SalesChannel" AS ENUM ('EMAIL', 'INSTAGRAM', 'WHATSAPP');
CREATE TYPE "SalesTask" AS ENUM ('FIRST_CONTACT', 'FOLLOW_UP', 'REPLY', 'OBJECTION', 'NEGOTIATION');
CREATE TYPE "SalesDraftStatus" AS ENUM ('DRAFT', 'SENT', 'DISCARDED');

-- CreateTable
CREATE TABLE "SalesDraft" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "channel" "SalesChannel" NOT NULL,
    "task" "SalesTask" NOT NULL,
    "subject" TEXT,
    "body" TEXT NOT NULL,
    "analysis" JSONB NOT NULL,
    "flags" JSONB NOT NULL,
    "escalate" BOOLEAN NOT NULL DEFAULT false,
    "escalationReason" TEXT,
    "source" TEXT NOT NULL,
    "salesVersion" INTEGER NOT NULL,
    "commercialVersion" INTEGER NOT NULL,
    "theirMessage" TEXT,
    "editedByOwner" BOOLEAN NOT NULL DEFAULT false,
    "status" "SalesDraftStatus" NOT NULL DEFAULT 'DRAFT',
    "sentAt" TIMESTAMP(3),
    "activityId" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SalesDraft_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SalesDraft_businessId_createdAt_idx" ON "SalesDraft"("businessId", "createdAt");
CREATE INDEX "SalesDraft_status_idx" ON "SalesDraft"("status");

-- AddForeignKey
ALTER TABLE "SalesDraft" ADD CONSTRAINT "SalesDraft_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
