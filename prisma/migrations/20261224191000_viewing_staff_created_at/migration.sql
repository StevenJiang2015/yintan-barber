-- AlterTable
ALTER TABLE "ViewingStaff" ADD COLUMN "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- 存量种子顾问（固定 id 以 staff- 开头）早于运行时新建的 cuid 顾问
UPDATE "ViewingStaff" SET "createdAt" = "createdAt" - INTERVAL '1 day' WHERE "id" LIKE 'staff-%';
