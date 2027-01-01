-- P0-5: 房产场景最小行为埋点表 RentalEvent（M1，无外键约束，幂等去重键 + 4 组查询索引）
CREATE TYPE "RentalEventType" AS ENUM (
  'PROPERTY_IMPRESSION',
  'PROPERTY_DETAIL',
  'PROPERTY_COMPARE',
  'VIDEO_PLAY',
  'DEMAND_UPDATED'
);

CREATE TABLE "RentalEvent" (
  "id" TEXT NOT NULL,
  "providerId" TEXT NOT NULL,
  "propertyId" TEXT,
  "actorKey" TEXT NOT NULL,
  "type" "RentalEventType" NOT NULL,
  "source" TEXT,
  "bucketKey" TEXT,
  "payload" JSONB,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "RentalEvent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "RentalEvent_bucketKey_key" ON "RentalEvent"("bucketKey");
CREATE INDEX "RentalEvent_providerId_type_createdAt_idx" ON "RentalEvent"("providerId", "type", "createdAt");
CREATE INDEX "RentalEvent_propertyId_type_createdAt_idx" ON "RentalEvent"("propertyId", "type", "createdAt");
CREATE INDEX "RentalEvent_providerId_source_createdAt_idx" ON "RentalEvent"("providerId", "source", "createdAt");
CREATE INDEX "RentalEvent_createdAt_idx" ON "RentalEvent"("createdAt");
