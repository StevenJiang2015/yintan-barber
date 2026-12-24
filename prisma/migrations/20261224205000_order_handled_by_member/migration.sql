-- AlterTable
ALTER TABLE "PropertyOrder" ADD COLUMN "handledByMemberId" TEXT;

-- CreateIndex
CREATE INDEX "PropertyOrder_providerId_handledByMemberId_status_idx" ON "PropertyOrder"("providerId", "handledByMemberId", "status");
