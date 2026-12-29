-- CreateEnum
CREATE TYPE "RentalDraftStatus" AS ENUM ('QUEUED', 'EXTRACTING', 'READY', 'FAILED', 'PUBLISHED', 'DISCARDED');

-- CreateEnum
CREATE TYPE "RentalDraftExtractionMode" AS ENUM ('TEXT_ONLY', 'ASR', 'ASR_PLUS_NOTE', 'VLM_FALLBACK');

-- CreateTable
CREATE TABLE "RentalListingDraft" (
    "id" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "cityId" TEXT NOT NULL DEFAULT 'yintan',
    "status" "RentalDraftStatus" NOT NULL DEFAULT 'QUEUED',
    "extractionMode" "RentalDraftExtractionMode",
    "sourceType" TEXT NOT NULL DEFAULT 'h5',
    "videoKey" TEXT,
    "posterKey" TEXT,
    "videoDurationSec" INTEGER,
    "videoWidth" INTEGER,
    "videoHeight" INTEGER,
    "extraImageKeys" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "merchantNote" TEXT,
    "transcript" TEXT,
    "draftPayload" JSONB NOT NULL DEFAULT '{}',
    "costMicroCny" INTEGER NOT NULL DEFAULT 0,
    "extractMs" INTEGER,
    "errorMessage" TEXT,
    "publishedPropertyId" TEXT,
    "publishedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "RentalListingDraft_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "RentalListingDraft_publishedPropertyId_key" ON "RentalListingDraft"("publishedPropertyId");

-- CreateIndex
CREATE INDEX "RentalListingDraft_providerId_status_createdAt_idx" ON "RentalListingDraft"("providerId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "RentalListingDraft_status_updatedAt_idx" ON "RentalListingDraft"("status", "updatedAt");

-- AddForeignKey
ALTER TABLE "RentalListingDraft" ADD CONSTRAINT "RentalListingDraft_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "Provider"("id") ON DELETE CASCADE ON UPDATE CASCADE;
