-- P0-1: 客户 AI 跟进简报（可空 JSONB，零历史回填风险）
ALTER TABLE "PropertyOrder" ADD COLUMN "aiBriefing" JSONB;
