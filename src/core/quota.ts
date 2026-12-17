import { db } from "./db";
import { env } from "./env";
import { fail } from "./http";
import { todaySh } from "./time";

export type QuotaResult = {
  allowed: boolean;
  count: number;
  remaining: number;
};

/**
 * 基于 PostgreSQL QuotaCounter 的跨 Serverless 实例原子计数。
 * 单条 INSERT ... ON CONFLICT DO UPDATE 完成「过期重置 + 原子自增」。
 */
export async function consumeQuota(key: string, limit: number, windowMs: number): Promise<QuotaResult> {
  if (limit <= 0) return { allowed: true, count: 0, remaining: Number.POSITIVE_INFINITY };
  const expiresAt = new Date(Date.now() + windowMs);
  const rows = await db.$queryRaw<{ count: number }[]>`
    INSERT INTO "QuotaCounter" ("key", "count", "expiresAt")
    VALUES (${key}, 1, ${expiresAt})
    ON CONFLICT ("key") DO UPDATE SET
      "count" = CASE WHEN "QuotaCounter"."expiresAt" <= NOW() THEN 1 ELSE "QuotaCounter"."count" + 1 END,
      "expiresAt" = CASE WHEN "QuotaCounter"."expiresAt" <= NOW() THEN ${expiresAt} ELSE "QuotaCounter"."expiresAt" END
    RETURNING "count"
  `;
  const count = Number(rows[0]?.count ?? 1);
  return {
    allowed: count <= limit,
    count,
    remaining: Math.max(0, limit - count),
  };
}

/** 跨实例速率限制：超限时直接抛出 429 */
export async function checkRateLimit(key: string, limit: number, windowMs: number): Promise<void> {
  const res = await consumeQuota(`rl:${key}`, limit, windowMs);
  if (!res.allowed) {
    throw fail(429, "rate_limited", "操作太频繁，请稍后再试");
  }
}

/**
 * 单用户日级 AI 对话配额检查（上海时区自然日分桶，TTL 25 小时）。
 * 超限时不抛错，返回 allowed=false 由调用方静默降级至规则引擎，保证不丢成交。
 */
export async function checkDailyAiQuota(userId: string, sceneId: string, limit = env().AI_DAILY_QUOTA): Promise<QuotaResult> {
  if (limit <= 0) return { allowed: true, count: 0, remaining: Number.POSITIVE_INFINITY };
  const day = todaySh();
  return consumeQuota(`ai:day:${day}:${sceneId}:${userId}`, limit, 25 * 3600 * 1000);
}

/** 清理已过期的 QuotaCounter 桶记录（挂载至 /api/cron/tick） */
export async function purgeExpiredQuotas(): Promise<number> {
  const res = await db.quotaCounter.deleteMany({
    where: { expiresAt: { lte: new Date() } },
  });
  return res.count;
}
