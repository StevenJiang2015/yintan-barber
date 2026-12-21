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
 * 单条 INSERT ... ON CONFLICT DO UPDATE 完成「过期重置 + 原子自增」；amount 用于按量计费（如视频 MB）。
 */
export async function consumeQuota(key: string, limit: number, windowMs: number, amount = 1): Promise<QuotaResult> {
  if (limit <= 0) return { allowed: true, count: 0, remaining: Number.POSITIVE_INFINITY };
  const inc = Math.max(1, Math.ceil(amount));
  const expiresAt = new Date(Date.now() + windowMs);
  const rows = await db.$queryRaw<{ count: number }[]>`
    INSERT INTO "QuotaCounter" ("key", "count", "expiresAt")
    VALUES (${key}, ${inc}, ${expiresAt})
    ON CONFLICT ("key") DO UPDATE SET
      "count" = CASE WHEN "QuotaCounter"."expiresAt" <= NOW() THEN ${inc} ELSE "QuotaCounter"."count" + ${inc} END,
      "expiresAt" = CASE WHEN "QuotaCounter"."expiresAt" <= NOW() THEN ${expiresAt} ELSE "QuotaCounter"."expiresAt" END
    RETURNING "count"
  `;
  const count = Number(rows[0]?.count ?? inc);
  return {
    allowed: count <= limit,
    count,
    remaining: Math.max(0, limit - count),
  };
}

/** 回退一次未生效的扣减（如超额拒绝时把本次估算量退回，保持计量与实际放行一致） */
export async function refundQuota(key: string, amount = 1): Promise<void> {
  const dec = Math.max(1, Math.ceil(amount));
  await db.$executeRaw`
    UPDATE "QuotaCounter" SET "count" = GREATEST(0, "count" - ${dec})
    WHERE "key" = ${key} AND "expiresAt" > NOW()
  `;
}

/** 删除计数桶（如撤销去重标记） */
export async function clearQuota(key: string): Promise<void> {
  await db.quotaCounter.deleteMany({ where: { key } });
}

/** 只读当前计数（过期视为 0） */
export async function peekQuota(key: string): Promise<number> {
  const row = await db.quotaCounter.findUnique({ where: { key } });
  return row && row.expiresAt.getTime() > Date.now() ? row.count : 0;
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

/**
 * AI 调用分层日配额（上海时区自然日，TTL 25 小时）：
 * 顺序为 单用户 → 单 IP（有可信 X-Real-IP 时）→ 平台全局。
 * 任一层超限即返回 false（由调用方静默降级至规则引擎）；后层被拒时回退前层计数，避免误扣。
 */
export async function consumeAiGuardQuotas(opts: {
  userId: string;
  sceneId: string;
  ip?: string;
}): Promise<boolean> {
  const e = env();
  const day = todaySh();
  const ttl = 25 * 3600 * 1000;

  const userKey = `ai:day:${day}:${opts.sceneId}:${opts.userId}`;
  const userRefundable = e.AI_DAILY_QUOTA > 0;
  if (userRefundable) {
    const u = await consumeQuota(userKey, e.AI_DAILY_QUOTA, ttl);
    if (!u.allowed) return false;
  }

  const ip = opts.ip?.trim().slice(0, 64);
  const ipKey = ip ? `ai:day:${day}:ip:${ip}` : undefined;
  const ipRefundable = Boolean(ipKey && e.AI_DAILY_IP_QUOTA > 0);
  if (ipRefundable && ipKey) {
    const r = await consumeQuota(ipKey, e.AI_DAILY_IP_QUOTA, ttl);
    if (!r.allowed) {
      if (userRefundable) await refundQuota(userKey);
      return false;
    }
  }

  const globalKey = `ai:day:${day}:global`;
  if (e.AI_DAILY_GLOBAL_QUOTA > 0) {
    const g = await consumeQuota(globalKey, e.AI_DAILY_GLOBAL_QUOTA, ttl);
    if (!g.allowed) {
      if (ipRefundable && ipKey) await refundQuota(ipKey);
      if (userRefundable) await refundQuota(userKey);
      return false;
    }
  }

  return true;
}

/** 清理已过期的 QuotaCounter 桶记录（挂载至 /api/cron/tick） */
export async function purgeExpiredQuotas(): Promise<number> {
  const res = await db.quotaCounter.deleteMany({
    where: { expiresAt: { lte: new Date() } },
  });
  return res.count;
}
