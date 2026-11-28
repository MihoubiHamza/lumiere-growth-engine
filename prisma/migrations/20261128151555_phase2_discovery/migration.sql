-- CreateEnum
CREATE TYPE "CompaniesHouseMatch" AS ENUM ('NOT_CHECKED', 'NO_RELIABLE_MATCH', 'POSSIBLE_MATCH', 'MATCHED_BY_WEBSITE_NUMBER');

-- CreateEnum
CREATE TYPE "DiscoverySource" AS ENUM ('FIXTURE', 'OSM_EXTRACT');

-- CreateEnum
CREATE TYPE "DiscoveryAreaMode" AS ENUM ('CITY_RADIUS', 'POSTCODE_PREFIX', 'CITY_TAG');

-- CreateEnum
CREATE TYPE "DiscoveryJobStatus" AS ENUM ('QUEUED', 'COLLECTING', 'ENRICHING', 'PAUSED', 'COMPLETED', 'CANCELLED', 'FAILED');

-- CreateEnum
CREATE TYPE "EnrichmentStatus" AS ENUM ('NOT_NEEDED', 'PENDING', 'RUNNING', 'DONE', 'PARTIAL', 'FAILED', 'BLOCKED_BY_ROBOTS', 'SKIPPED');

-- CreateEnum
CREATE TYPE "CandidateReview" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'IMPORTED', 'ATTACHED');

-- AlterEnum
ALTER TYPE "ActivityType" ADD VALUE 'DISCOVERY_ATTACHED';

-- AlterEnum
ALTER TYPE "DataOrigin" ADD VALUE 'REAL';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "SourceType" ADD VALUE 'OPENSTREETMAP';
ALTER TYPE "SourceType" ADD VALUE 'WEBSITE';
ALTER TYPE "SourceType" ADD VALUE 'COMPANIES_HOUSE';

-- AlterTable
ALTER TABLE "Business" ADD COLUMN     "bookingUrl" TEXT,
ADD COLUMN     "companiesHouseMatch" "CompaniesHouseMatch" NOT NULL DEFAULT 'NOT_CHECKED',
ADD COLUMN     "companiesHouseNote" TEXT,
ADD COLUMN     "companyStatus" TEXT,
ADD COLUMN     "contactPageUrl" TEXT,
ADD COLUMN     "socialLinks" TEXT[];

-- AlterTable
ALTER TABLE "BusinessSource" ADD COLUMN     "discoveredBusinessId" TEXT;

-- AlterTable
ALTER TABLE "Qualification" ADD COLUMN     "factors" JSONB;

-- CreateTable
CREATE TABLE "AppSetting" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedById" TEXT,

    CONSTRAINT "AppSetting_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "DiscoveryJob" (
    "id" TEXT NOT NULL,
    "status" "DiscoveryJobStatus" NOT NULL DEFAULT 'QUEUED',
    "source" "DiscoverySource" NOT NULL,
    "dataOrigin" "DataOrigin" NOT NULL,
    "countryCode" CHAR(2) NOT NULL,
    "area" TEXT NOT NULL,
    "areaMode" "DiscoveryAreaMode" NOT NULL,
    "radiusKm" INTEGER,
    "categories" "BusinessCategory"[],
    "maxResults" INTEGER NOT NULL,
    "enrichWebsites" BOOLEAN NOT NULL DEFAULT true,
    "enrichCompaniesHouse" BOOLEAN NOT NULL DEFAULT false,
    "extractFile" TEXT,
    "dedupeKey" TEXT NOT NULL,
    "scanned" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "pausedAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DiscoveryJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DiscoveredBusiness" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "sourceRef" TEXT NOT NULL,
    "sourceUrl" TEXT NOT NULL,
    "licence" TEXT NOT NULL,
    "discoveredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sourceLastEdited" TIMESTAMP(3),
    "rawTags" JSONB NOT NULL,
    "name" TEXT NOT NULL,
    "category" "BusinessCategory" NOT NULL,
    "categoryReason" TEXT NOT NULL,
    "websiteUrl" TEXT,
    "websiteDomain" TEXT,
    "phone" TEXT,
    "email" TEXT,
    "emailKind" "ContactKind" NOT NULL DEFAULT 'UNKNOWN',
    "addressLine" TEXT,
    "city" TEXT,
    "postcode" TEXT,
    "countryCode" CHAR(2) NOT NULL,
    "lat" DOUBLE PRECISION,
    "lon" DOUBLE PRECISION,
    "services" TEXT[],
    "bookingPlatform" TEXT,
    "bookingUrl" TEXT,
    "contactPageUrl" TEXT,
    "socialLinks" TEXT[],
    "companyNumberOnSite" TEXT,
    "legalNameOnSite" TEXT,
    "fields" JSONB NOT NULL,
    "enrichmentStatus" "EnrichmentStatus" NOT NULL DEFAULT 'NOT_NEEDED',
    "enrichmentError" TEXT,
    "enrichmentAttempts" INTEGER NOT NULL DEFAULT 0,
    "enrichedAt" TIMESTAMP(3),
    "pagesFetched" INTEGER NOT NULL DEFAULT 0,
    "chMatch" "CompaniesHouseMatch" NOT NULL DEFAULT 'NOT_CHECKED',
    "chData" JSONB,
    "duplicates" JSONB NOT NULL,
    "score" INTEGER,
    "scoreFactors" JSONB,
    "reviewReasons" TEXT[],
    "review" "CandidateReview" NOT NULL DEFAULT 'PENDING',
    "reviewedAt" TIMESTAMP(3),
    "importedBusinessId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DiscoveredBusiness_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DiscoveryJob_status_idx" ON "DiscoveryJob"("status");

-- CreateIndex
CREATE INDEX "DiscoveryJob_dedupeKey_idx" ON "DiscoveryJob"("dedupeKey");

-- CreateIndex
CREATE INDEX "DiscoveredBusiness_jobId_review_idx" ON "DiscoveredBusiness"("jobId", "review");

-- CreateIndex
CREATE INDEX "DiscoveredBusiness_jobId_enrichmentStatus_idx" ON "DiscoveredBusiness"("jobId", "enrichmentStatus");

-- CreateIndex
CREATE UNIQUE INDEX "DiscoveredBusiness_jobId_sourceRef_key" ON "DiscoveredBusiness"("jobId", "sourceRef");

-- CreateIndex
CREATE INDEX "Business_companyNumber_idx" ON "Business"("companyNumber");

-- AddForeignKey
ALTER TABLE "DiscoveredBusiness" ADD CONSTRAINT "DiscoveredBusiness_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "DiscoveryJob"("id") ON DELETE CASCADE ON UPDATE CASCADE;
