-- AlterTable
ALTER TABLE "Service" ADD COLUMN     "defaultFor" TEXT[] DEFAULT ARRAY[]::TEXT[];
