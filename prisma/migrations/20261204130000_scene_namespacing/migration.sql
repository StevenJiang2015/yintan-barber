-- 多场景支持：对话按 (用户, 场景) 隔离；任务类型带场景前缀。
-- 已有对话全部归入理发场景（默认值 haircut），原 userId 唯一 → (userId, sceneId) 唯一，不会产生重复。

-- DropIndex
DROP INDEX "Conversation_userId_key";

-- AlterTable
ALTER TABLE "Conversation" ADD COLUMN     "sceneId" TEXT NOT NULL DEFAULT 'haircut';

-- CreateIndex
CREATE UNIQUE INDEX "Conversation_userId_sceneId_key" ON "Conversation"("userId", "sceneId");

-- 任务类型改为 "<sceneId>.<name>"：把已有的未带前缀任务迁移到理发场景
UPDATE "Job" SET "type" = 'haircut.' || "type" WHERE "type" NOT LIKE '%.%';
