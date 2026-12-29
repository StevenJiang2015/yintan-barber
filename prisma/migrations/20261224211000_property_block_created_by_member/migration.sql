-- AlterTable
ALTER TABLE "Property" ADD COLUMN "createdByMemberId" TEXT;

-- AlterTable
ALTER TABLE "RentalBlock" ADD COLUMN "createdByMemberId" TEXT;

-- CreateIndex
CREATE INDEX "Property_providerId_createdByMemberId_active_idx" ON "Property"("providerId", "createdByMemberId", "active");

-- CreateIndex
CREATE INDEX "RentalBlock_providerId_createdByMemberId_idx" ON "RentalBlock"("providerId", "createdByMemberId");
