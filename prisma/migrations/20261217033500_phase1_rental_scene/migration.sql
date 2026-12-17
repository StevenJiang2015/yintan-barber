-- CreateEnum
CREATE TYPE "PropertyMediaType" AS ENUM ('IMAGE', 'VIDEO');

-- CreateEnum
CREATE TYPE "MediaModerationStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "PropertyOrderKind" AS ENUM ('VIEWING', 'STAY');

-- CreateEnum
CREATE TYPE "PropertyOrderIntent" AS ENUM ('SALE', 'RENT');

-- CreateEnum
CREATE TYPE "ViewingMode" AS ENUM ('IN_PERSON', 'VIDEO');

-- CreateEnum
CREATE TYPE "PropertyOrderStatus" AS ENUM ('PENDING', 'CONFIRMED', 'CHECKED_IN', 'COMPLETED', 'REJECTED', 'EXPIRED', 'CANCELLED');

-- CreateTable
CREATE TABLE "City" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "City_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "District" (
    "id" TEXT NOT NULL,
    "cityId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "summary" TEXT NOT NULL DEFAULT '',
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "sort" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "District_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Community" (
    "id" TEXT NOT NULL,
    "cityId" TEXT NOT NULL,
    "districtId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "aliases" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "lat" DOUBLE PRECISION NOT NULL,
    "lng" DOUBLE PRECISION NOT NULL,
    "hasCentralHeating" BOOLEAN NOT NULL DEFAULT false,
    "beachDistanceM" INTEGER NOT NULL DEFAULT 500,
    "buildYear" INTEGER,
    "elevatorNote" TEXT NOT NULL DEFAULT '',
    "coverPosterKey" TEXT,
    "sharedMedia" JSONB NOT NULL DEFAULT '[]',
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],

    CONSTRAINT "Community_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ViewingStaff" (
    "id" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "memberId" TEXT,
    "name" TEXT NOT NULL,
    "openHours" JSONB NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "ViewingStaff_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Property" (
    "id" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "cityId" TEXT NOT NULL,
    "districtId" TEXT NOT NULL,
    "communityId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "subtitle" TEXT NOT NULL DEFAULT '',
    "layout" TEXT NOT NULL,
    "bedrooms" INTEGER NOT NULL DEFAULT 2,
    "areaSqm" DOUBLE PRECISION NOT NULL,
    "floorInfo" TEXT NOT NULL DEFAULT '',
    "hasElevator" BOOLEAN NOT NULL DEFAULT true,
    "orientation" TEXT NOT NULL DEFAULT '朝南',
    "seaView" BOOLEAN NOT NULL DEFAULT false,
    "maxGuests" INTEGER NOT NULL DEFAULT 4,
    "amenities" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "highlights" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "description" TEXT NOT NULL,
    "coverPosterKey" TEXT NOT NULL,
    "hasVideo" BOOLEAN NOT NULL DEFAULT false,
    "primaryVideoDurationSec" INTEGER,
    "descriptionEmbedding" DOUBLE PRECISION[] DEFAULT ARRAY[]::DOUBLE PRECISION[],
    "saleEnabled" BOOLEAN NOT NULL DEFAULT false,
    "saleConfig" JSONB,
    "rentEnabled" BOOLEAN NOT NULL DEFAULT false,
    "rentConfig" JSONB,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "sort" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Property_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PropertyMedia" (
    "id" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "propertyId" TEXT NOT NULL,
    "type" "PropertyMediaType" NOT NULL,
    "roomTag" TEXT NOT NULL DEFAULT 'living',
    "storageKey" TEXT NOT NULL,
    "posterKey" TEXT,
    "hlsUrl" TEXT,
    "durationSec" INTEGER,
    "width" INTEGER,
    "height" INTEGER,
    "caption" TEXT,
    "aiSummary" TEXT,
    "moderationStatus" "MediaModerationStatus" NOT NULL DEFAULT 'APPROVED',
    "sort" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PropertyMedia_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RentalUnit" (
    "id" TEXT NOT NULL,
    "propertyId" TEXT NOT NULL,
    "unitLabel" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "RentalUnit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RentalBlock" (
    "id" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "startDate" DATE NOT NULL,
    "endDate" DATE NOT NULL,
    "reason" TEXT NOT NULL DEFAULT '线下占档',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RentalBlock_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PropertyOrder" (
    "id" TEXT NOT NULL,
    "orderNo" TEXT NOT NULL,
    "kind" "PropertyOrderKind" NOT NULL,
    "intent" "PropertyOrderIntent" NOT NULL,
    "status" "PropertyOrderStatus" NOT NULL DEFAULT 'PENDING',
    "userId" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "propertyId" TEXT NOT NULL,
    "extraPropertyIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "staffId" TEXT,
    "viewingMode" "ViewingMode",
    "startAt" TIMESTAMPTZ(3),
    "endAt" TIMESTAMPTZ(3),
    "unitId" TEXT,
    "checkIn" DATE,
    "checkOut" DATE,
    "guests" INTEGER NOT NULL DEFAULT 1,
    "estPriceCents" INTEGER,
    "priceBreakdown" JSONB,
    "remark" TEXT,
    "rejectReason" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "scopeKey" TEXT NOT NULL DEFAULT 'default',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "PropertyOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PropertyOrderEvent" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "fromStatus" "PropertyOrderStatus",
    "toStatus" "PropertyOrderStatus" NOT NULL,
    "actor" TEXT NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PropertyOrderEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "District_cityId_sort_idx" ON "District"("cityId", "sort");

-- CreateIndex
CREATE INDEX "Community_cityId_districtId_idx" ON "Community"("cityId", "districtId");

-- CreateIndex
CREATE INDEX "ViewingStaff_providerId_active_idx" ON "ViewingStaff"("providerId", "active");

-- CreateIndex
CREATE INDEX "Property_cityId_active_saleEnabled_rentEnabled_idx" ON "Property"("cityId", "active", "saleEnabled", "rentEnabled");

-- CreateIndex
CREATE INDEX "Property_providerId_active_idx" ON "Property"("providerId", "active");

-- CreateIndex
CREATE INDEX "Property_communityId_idx" ON "Property"("communityId");

-- CreateIndex
CREATE INDEX "Property_hasVideo_idx" ON "Property"("hasVideo");

-- CreateIndex
CREATE INDEX "PropertyMedia_propertyId_moderationStatus_sort_idx" ON "PropertyMedia"("propertyId", "moderationStatus", "sort");

-- CreateIndex
CREATE INDEX "PropertyMedia_providerId_idx" ON "PropertyMedia"("providerId");

-- CreateIndex
CREATE INDEX "RentalUnit_propertyId_active_idx" ON "RentalUnit"("propertyId", "active");

-- CreateIndex
CREATE INDEX "RentalBlock_unitId_startDate_endDate_idx" ON "RentalBlock"("unitId", "startDate", "endDate");

-- CreateIndex
CREATE INDEX "RentalBlock_providerId_idx" ON "RentalBlock"("providerId");

-- CreateIndex
CREATE UNIQUE INDEX "PropertyOrder_orderNo_key" ON "PropertyOrder"("orderNo");

-- CreateIndex
CREATE UNIQUE INDEX "PropertyOrder_idempotencyKey_key" ON "PropertyOrder"("idempotencyKey");

-- CreateIndex
CREATE INDEX "PropertyOrder_providerId_status_createdAt_idx" ON "PropertyOrder"("providerId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "PropertyOrder_userId_status_idx" ON "PropertyOrder"("userId", "status");

-- CreateIndex
CREATE INDEX "PropertyOrder_unitId_checkIn_checkOut_idx" ON "PropertyOrder"("unitId", "checkIn", "checkOut");

-- CreateIndex
CREATE INDEX "PropertyOrder_staffId_startAt_idx" ON "PropertyOrder"("staffId", "startAt");

-- CreateIndex
CREATE INDEX "PropertyOrderEvent_orderId_idx" ON "PropertyOrderEvent"("orderId");

-- AddForeignKey
ALTER TABLE "District" ADD CONSTRAINT "District_cityId_fkey" FOREIGN KEY ("cityId") REFERENCES "City"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Community" ADD CONSTRAINT "Community_cityId_fkey" FOREIGN KEY ("cityId") REFERENCES "City"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Community" ADD CONSTRAINT "Community_districtId_fkey" FOREIGN KEY ("districtId") REFERENCES "District"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ViewingStaff" ADD CONSTRAINT "ViewingStaff_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "Provider"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Property" ADD CONSTRAINT "Property_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "Provider"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Property" ADD CONSTRAINT "Property_cityId_fkey" FOREIGN KEY ("cityId") REFERENCES "City"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Property" ADD CONSTRAINT "Property_districtId_fkey" FOREIGN KEY ("districtId") REFERENCES "District"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Property" ADD CONSTRAINT "Property_communityId_fkey" FOREIGN KEY ("communityId") REFERENCES "Community"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PropertyMedia" ADD CONSTRAINT "PropertyMedia_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "Provider"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PropertyMedia" ADD CONSTRAINT "PropertyMedia_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RentalUnit" ADD CONSTRAINT "RentalUnit_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RentalBlock" ADD CONSTRAINT "RentalBlock_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "Provider"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RentalBlock" ADD CONSTRAINT "RentalBlock_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "RentalUnit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PropertyOrder" ADD CONSTRAINT "PropertyOrder_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PropertyOrder" ADD CONSTRAINT "PropertyOrder_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "Provider"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PropertyOrder" ADD CONSTRAINT "PropertyOrder_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PropertyOrder" ADD CONSTRAINT "PropertyOrder_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "ViewingStaff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PropertyOrder" ADD CONSTRAINT "PropertyOrder_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "RentalUnit"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PropertyOrderEvent" ADD CONSTRAINT "PropertyOrderEvent_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "PropertyOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- 双 GIST 排他防撞约束（依赖 init 迁移已启用的 btree_gist）
-- 1. 看房防撞：同一带看人（ViewingStaff）在同一时间槽 [startAt, endAt) 绝不撞单
ALTER TABLE "PropertyOrder" ADD CONSTRAINT "property_viewing_no_overlap"
  EXCLUDE USING gist ("staffId" WITH =, tstzrange("startAt", "endAt", '[)') WITH &&)
  WHERE ("kind" = 'VIEWING' AND "status" IN ('PENDING', 'CONFIRMED'));

-- 2. 租房防重租：同一物理套间（RentalUnit）在入住日期区间 [checkIn, checkOut) 绝不重叠
-- 左闭右开 [) 天然允许同日退房与同日入住无缝衔接
ALTER TABLE "PropertyOrder" ADD CONSTRAINT "property_stay_no_overlap"
  EXCLUDE USING gist ("unitId" WITH =, daterange("checkIn", "checkOut", '[)') WITH &&)
  WHERE ("kind" = 'STAY' AND "status" IN ('PENDING', 'CONFIRMED', 'CHECKED_IN'));
