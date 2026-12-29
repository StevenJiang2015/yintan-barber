-- CreateEnum
CREATE TYPE "ProviderMemberRole" AS ENUM ('OWNER', 'STAFF');

-- DropIndex
DROP INDEX "Conversation_userId_sceneId_key";

-- AlterTable
ALTER TABLE "Conversation" ADD COLUMN     "scopeKey" TEXT NOT NULL DEFAULT 'default';

-- CreateTable
CREATE TABLE "Provider" (
    "id" TEXT NOT NULL,
    "sceneId" TEXT NOT NULL,
    "cityId" TEXT,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "wechatId" TEXT,
    "wecomWebhook" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "config" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Provider_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProviderMember" (
    "id" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "openid" TEXT,
    "role" "ProviderMemberRole" NOT NULL DEFAULT 'STAFF',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProviderMember_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "KnowledgeDoc" (
    "id" TEXT NOT NULL,
    "sceneId" TEXT NOT NULL,
    "cityId" TEXT,
    "districtId" TEXT,
    "communityId" TEXT,
    "slug" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'guide',
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "contentHash" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "KnowledgeDoc_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "KnowledgeChunk" (
    "id" TEXT NOT NULL,
    "docId" TEXT NOT NULL,
    "sceneId" TEXT NOT NULL,
    "cityId" TEXT,
    "districtId" TEXT,
    "communityId" TEXT,
    "heading" TEXT NOT NULL DEFAULT '',
    "content" TEXT NOT NULL,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "embedding" DOUBLE PRECISION[] DEFAULT ARRAY[]::DOUBLE PRECISION[],
    "chunkIndex" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "KnowledgeChunk_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "QuotaCounter" (
    "key" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "QuotaCounter_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "AgentTrace" (
    "id" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "sceneId" TEXT NOT NULL,
    "scopeKey" TEXT NOT NULL DEFAULT 'default',
    "providerId" TEXT,
    "channel" TEXT NOT NULL,
    "model" TEXT,
    "toolRounds" INTEGER NOT NULL DEFAULT 0,
    "toolCalls" JSONB NOT NULL DEFAULT '[]',
    "promptTokens" INTEGER NOT NULL DEFAULT 0,
    "cachedTokens" INTEGER NOT NULL DEFAULT 0,
    "completionTokens" INTEGER NOT NULL DEFAULT 0,
    "costMicroCny" INTEGER NOT NULL DEFAULT 0,
    "ragTopScore" DOUBLE PRECISION,
    "factCheckMismatch" BOOLEAN NOT NULL DEFAULT false,
    "ttftMs" INTEGER,
    "totalMs" INTEGER NOT NULL DEFAULT 0,
    "ok" BOOLEAN NOT NULL DEFAULT true,
    "fallbackReason" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentTrace_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" TEXT NOT NULL,
    "providerId" TEXT,
    "actorId" TEXT,
    "actorRole" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "targetType" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "result" TEXT NOT NULL,
    "diff" JSONB,
    "ip" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Provider_sceneId_cityId_status_idx" ON "Provider"("sceneId", "cityId", "status");

-- CreateIndex
CREATE INDEX "ProviderMember_userId_active_idx" ON "ProviderMember"("userId", "active");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderMember_providerId_userId_key" ON "ProviderMember"("providerId", "userId");

-- CreateIndex
CREATE INDEX "KnowledgeDoc_sceneId_cityId_districtId_communityId_idx" ON "KnowledgeDoc"("sceneId", "cityId", "districtId", "communityId");

-- CreateIndex
CREATE UNIQUE INDEX "KnowledgeDoc_sceneId_slug_key" ON "KnowledgeDoc"("sceneId", "slug");

-- CreateIndex
CREATE INDEX "KnowledgeChunk_sceneId_cityId_idx" ON "KnowledgeChunk"("sceneId", "cityId");

-- CreateIndex
CREATE INDEX "KnowledgeChunk_communityId_idx" ON "KnowledgeChunk"("communityId");

-- CreateIndex
CREATE INDEX "QuotaCounter_expiresAt_idx" ON "QuotaCounter"("expiresAt");

-- CreateIndex
CREATE INDEX "AgentTrace_sceneId_createdAt_idx" ON "AgentTrace"("sceneId", "createdAt");

-- CreateIndex
CREATE INDEX "AgentTrace_conversationId_createdAt_idx" ON "AgentTrace"("conversationId", "createdAt");

-- CreateIndex
CREATE INDEX "AgentTrace_providerId_createdAt_idx" ON "AgentTrace"("providerId", "createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_providerId_createdAt_idx" ON "AuditLog"("providerId", "createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_action_createdAt_idx" ON "AuditLog"("action", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Conversation_userId_sceneId_scopeKey_key" ON "Conversation"("userId", "sceneId", "scopeKey");

-- AddForeignKey
ALTER TABLE "ProviderMember" ADD CONSTRAINT "ProviderMember_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "Provider"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProviderMember" ADD CONSTRAINT "ProviderMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KnowledgeChunk" ADD CONSTRAINT "KnowledgeChunk_docId_fkey" FOREIGN KEY ("docId") REFERENCES "KnowledgeDoc"("id") ON DELETE CASCADE ON UPDATE CASCADE;

