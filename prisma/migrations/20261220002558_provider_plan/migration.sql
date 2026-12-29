-- CreateEnum
CREATE TYPE "ProviderPlan" AS ENUM ('BASIC', 'STANDARD', 'TEAM');

-- AlterTable
ALTER TABLE "Provider" ADD COLUMN     "plan" "ProviderPlan" NOT NULL DEFAULT 'BASIC',
ADD COLUMN     "planExpiresAt" TIMESTAMPTZ(3),
ADD COLUMN     "planOverrides" JSONB NOT NULL DEFAULT '{}';

-- CreateIndex
CREATE INDEX "Provider_planExpiresAt_idx" ON "Provider"("planExpiresAt");
