import type { Prisma, ProviderPlan } from "@/generated/prisma/client";
import { db } from "./db";
import { fail } from "./http";
import { shParts } from "./time";

/**
 * 商户年费套餐额度（数值即定价策略，改档位只改这里）。
 * - staff：带看/服务顾问数；activeProperties：在架房源数（下架不占额）；
 * - videoMbMonth：每自然月（上海时区）视频外网播放估算流量，单位 MB；
 * - aiCompareDay：商户维度每日 AI 对比摘要次数。
 */
export const PLAN_LIMITS = {
  BASIC: { priceYuan: 999, staff: 2, activeProperties: 30, videoMbMonth: 20 * 1024, aiCompareDay: 200 },
  STANDARD: { priceYuan: 1999, staff: 5, activeProperties: 100, videoMbMonth: 60 * 1024, aiCompareDay: 600 },
  TEAM: { priceYuan: 3999, staff: 10, activeProperties: 250, videoMbMonth: 200 * 1024, aiCompareDay: 1500 },
} as const satisfies Record<ProviderPlan, PlanLimits>;

export type PlanLimits = {
  priceYuan: number;
  staff: number;
  activeProperties: number;
  videoMbMonth: number;
  aiCompareDay: number;
};

export type LimitKey = Exclude<keyof PlanLimits, "priceYuan">;
const LIMIT_KEYS: readonly LimitKey[] = ["staff", "activeProperties", "videoMbMonth", "aiCompareDay"];

/** 到期后的全功能宽限天数 */
export const GRACE_DAYS = 7;
const DAY_MS = 24 * 3600 * 1000;

/** ACTIVE：有效期内；GRACE：到期 7 天内（全功能 + 续费提醒）；LAPSED：宽限期后或商户被停用（只拦新增，不删存量） */
export type EntitlementState = "ACTIVE" | "GRACE" | "LAPSED";

export type Entitlement = {
  plan: ProviderPlan;
  state: EntitlementState;
  limits: PlanLimits;
  /** 距到期天数（向上取整，已过期为负数）；无到期时间为 null */
  daysLeft: number | null;
};

export type EntitlementInput = {
  plan: ProviderPlan;
  planExpiresAt: Date | null;
  planOverrides: unknown;
  status: string;
};

/** 解析 planOverrides：只接受已知额度键的非负整数，其余忽略 */
export function parsePlanOverrides(raw: unknown): Partial<Record<LimitKey, number>> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Partial<Record<LimitKey, number>> = {};
  for (const key of LIMIT_KEYS) {
    const v = (raw as Record<string, unknown>)[key];
    if (typeof v === "number" && Number.isInteger(v) && v >= 0) out[key] = v;
  }
  return out;
}

/** 纯函数：根据档位、到期时间、覆盖额度与商户状态计算当前权益（便于零数据库单测） */
export function resolveEntitlement(input: EntitlementInput, now = new Date()): Entitlement {
  const limits: PlanLimits = { ...PLAN_LIMITS[input.plan], ...parsePlanOverrides(input.planOverrides) };
  const daysLeft = input.planExpiresAt ? Math.ceil((input.planExpiresAt.getTime() - now.getTime()) / DAY_MS) : null;

  let state: EntitlementState = "ACTIVE";
  if (input.status !== "ACTIVE") {
    state = "LAPSED";
  } else if (input.planExpiresAt && input.planExpiresAt.getTime() <= now.getTime()) {
    state = now.getTime() - input.planExpiresAt.getTime() < GRACE_DAYS * DAY_MS ? "GRACE" : "LAPSED";
  }
  return { plan: input.plan, state, limits, daysLeft };
}

type Tx = Prisma.TransactionClient | typeof db;

const ENTITLEMENT_SELECT = { plan: true, planExpiresAt: true, planOverrides: true, status: true } as const;

/** 读取商户当前权益；商户不存在返回 null */
export async function loadEntitlement(providerId: string, tx: Tx = db, now = new Date()): Promise<Entitlement | null> {
  const row = await tx.provider.findUnique({ where: { id: providerId }, select: ENTITLEMENT_SELECT });
  return row ? resolveEntitlement(row, now) : null;
}

/**
 * 事务内对 Provider 行加 FOR UPDATE 锁后返回权益，
 * 用于「先计数再新增」的额度校验，避免并发导入同时通过 count < limit 的竞态。
 */
export async function lockEntitlement(tx: Prisma.TransactionClient, providerId: string, now = new Date()): Promise<Entitlement> {
  await tx.$queryRaw`SELECT 1 FROM "Provider" WHERE "id" = ${providerId} FOR UPDATE`;
  const ent = await loadEntitlement(providerId, tx, now);
  if (!ent) throw fail(404, "provider_not_found", "商户不存在");
  return ent;
}

export type CapacityDecision = { ok: true } | { ok: false; code: "plan_lapsed" | "plan_limit"; message: string };

const LIMIT_LABELS: Record<LimitKey, string> = {
  staff: "顾问数",
  activeProperties: "在架房源数",
  videoMbMonth: "本月视频流量",
  aiCompareDay: "今日 AI 对比次数",
};

/** 纯函数：判定新增后是否超出套餐额度（只拦新增：adding<=0 永远放行） */
export function evaluateCapacity(ent: Entitlement, key: LimitKey, current: number, adding = 1): CapacityDecision {
  if (adding <= 0) return { ok: true };
  if (ent.state === "LAPSED") {
    return { ok: false, code: "plan_lapsed", message: "套餐已过期，暂不能新增，请续费后继续使用（已有房源与订单不受影响）" };
  }
  const limit = ent.limits[key];
  if (current + adding > limit) {
    return {
      ok: false,
      code: "plan_limit",
      message: `${LIMIT_LABELS[key]}已达套餐上限（${current}/${limit}），可下架部分房源、加购额度或升级套餐`,
    };
  }
  return { ok: true };
}

/** 抛出 409 的额度断言 */
export function assertCapacity(ent: Entitlement, key: LimitKey, current: number, adding = 1): void {
  const d = evaluateCapacity(ent, key, current, adding);
  if (!d.ok) throw fail(409, d.code, d.message);
}

/** 上海时区自然月标识，如 "202612" */
export function monthKeySh(now = new Date()): string {
  const p = shParts(now);
  return `${p.y}${String(p.m).padStart(2, "0")}`;
}

/** 距下个上海自然月 1 日 0 点的毫秒数（用于月桶 TTL） */
export function msUntilNextMonthSh(now = new Date()): number {
  const p = shParts(now);
  const nextY = p.m === 12 ? p.y + 1 : p.y;
  const nextM = p.m === 12 ? 1 : p.m + 1;
  const nextStartUtc = Date.UTC(nextY, nextM - 1, 1) - 8 * 3600 * 1000;
  return Math.max(60_000, nextStartUtc - now.getTime());
}
