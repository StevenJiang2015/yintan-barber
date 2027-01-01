import { createHash } from "node:crypto";
import type { Prisma, RentalEventType } from "@/generated/prisma/client";
import { db } from "@/core/db";
import { shParts } from "@/core/time";

// P0-5 最小行为埋点（M1，对齐 docs/REPORTS_METRICS.md M0）：
// - 所有写入异常均吞掉仅告警，绝不阻断对话、视频播放与房源库主路径；
// - 绝不存储原始 IP（匿名访问使用 TOKEN_SECRET 加盐 SHA-256 截断）；
// - 曝光/详情/对比按 30 分钟桶幂等去重，视频播放按 2 小时桶与 vdedup 窗口对齐。

export const TRAFFIC_SOURCES = ["dy", "xhs", "sph", "pyq", "wx", "other"] as const;
export type TrafficSource = (typeof TRAFFIC_SOURCES)[number];

const SOURCE_ALIASES: Readonly<Record<string, TrafficSource>> = {
  dy: "dy",
  douyin: "dy",
  xhs: "xhs",
  xiaohongshu: "xhs",
  sph: "sph",
  channels: "sph",
  video: "sph",
  pyq: "pyq",
  moments: "pyq",
  wx: "wx",
  wechat: "wx",
  other: "other",
};

/** 归一化渠道来源参数 ?src=（白名单外归为 other，空值返回 undefined） */
export function normalizeTrafficSource(raw?: string | null): TrafficSource | undefined {
  if (!raw) return undefined;
  const key = raw.trim().toLowerCase().slice(0, 32);
  if (!key) return undefined;
  return SOURCE_ALIASES[key] ?? "other";
}

/** 构造脱敏主体键：已建立会话取 u:<userId>；无会话取加盐哈希 a:<hash16>（不落原始 IP） */
export function eventActorKey(userId?: string | null, rawIp?: string | null): string {
  if (userId) return `u:${userId}`;
  const ip = (rawIp ?? "anon").trim().slice(0, 64) || "anon";
  const secret = process.env.TOKEN_SECRET || "rental-event-salt";
  const digest = createHash("sha256").update(`${secret}:${ip}`).digest("hex").slice(0, 16);
  return `a:${digest}`;
}

export function bucket30m(now = new Date()): number {
  return Math.floor(now.getTime() / 1_800_000);
}

export function bucket2h(now = new Date()): number {
  return Math.floor(now.getTime() / 7_200_000);
}

/** 上海时区夜间/非工作时段判定（20:00–07:59），供周战报衡量“24h 数字前台”价值 */
export function isOffHoursSh(date: Date): boolean {
  const hour = shParts(date).hh;
  return hour >= 20 || hour < 8;
}

export type RentalEventTarget = {
  propertyId: string;
  providerId: string;
};

/** 批量记录房源曝光（30 分钟去重，providerId 一律取房源所属商户） */
export async function recordPropertyImpressions(
  items: readonly RentalEventTarget[],
  actorKey: string,
  source?: string,
  now = new Date(),
): Promise<void> {
  if (!items.length) return;
  const b = bucket30m(now);
  const src = normalizeTrafficSource(source);
  try {
    await db.rentalEvent.createMany({
      data: items.slice(0, 20).map((it) => ({
        providerId: it.providerId,
        propertyId: it.propertyId,
        actorKey,
        type: "PROPERTY_IMPRESSION" as RentalEventType,
        source: src ?? null,
        bucketKey: `imp:${actorKey}:${it.propertyId}:${b}`,
      })),
      skipDuplicates: true,
    });
  } catch (err) {
    console.warn("[rental:events] impression insert skipped", err);
  }
}

/** 记录房源详情查看（30 分钟去重） */
export async function recordPropertyDetail(
  item: RentalEventTarget,
  actorKey: string,
  source?: string,
  now = new Date(),
): Promise<void> {
  const b = bucket30m(now);
  const src = normalizeTrafficSource(source);
  try {
    await db.rentalEvent.createMany({
      data: [
        {
          providerId: item.providerId,
          propertyId: item.propertyId,
          actorKey,
          type: "PROPERTY_DETAIL" as RentalEventType,
          source: src ?? null,
          bucketKey: `det:${actorKey}:${item.propertyId}:${b}`,
        },
      ],
      skipDuplicates: true,
    });
  } catch (err) {
    console.warn("[rental:events] detail insert skipped", err);
  }
}

/** 记录房源横向对比（30 分钟去重） */
export async function recordPropertyCompare(
  items: readonly RentalEventTarget[],
  actorKey: string,
  source?: string,
  now = new Date(),
): Promise<void> {
  if (!items.length) return;
  const b = bucket30m(now);
  const src = normalizeTrafficSource(source);
  try {
    await db.rentalEvent.createMany({
      data: items.slice(0, 5).map((it) => ({
        providerId: it.providerId,
        propertyId: it.propertyId,
        actorKey,
        type: "PROPERTY_COMPARE" as RentalEventType,
        source: src ?? null,
        bucketKey: `cmp:${actorKey}:${it.propertyId}:${b}`,
        payload: { count: items.length },
      })),
      skipDuplicates: true,
    });
  } catch (err) {
    console.warn("[rental:events] compare insert skipped", err);
  }
}

/** 记录实拍视频有效播放（2 小时桶去重，与 vdedup 窗口对齐） */
export async function recordVideoPlay(
  media: { id: string; providerId: string; propertyId: string },
  actorKey: string,
  source?: string,
  now = new Date(),
): Promise<void> {
  const b = bucket2h(now);
  const src = normalizeTrafficSource(source);
  try {
    await db.rentalEvent.createMany({
      data: [
        {
          providerId: media.providerId,
          propertyId: media.propertyId,
          actorKey,
          type: "VIDEO_PLAY" as RentalEventType,
          source: src ?? null,
          bucketKey: `vplay:${actorKey}:${media.id}:${b}`,
        },
      ],
      skipDuplicates: true,
    });
  } catch (err) {
    console.warn("[rental:events] video play insert skipped", err);
  }
}

/** 记录客户结构化需求更新（仅私域态落库，保持 per-merchant 数据纯净） */
export async function recordDemandUpdated(
  providerId: string | undefined,
  actorKey: string,
  prefs: Record<string, unknown>,
  source?: string,
  now = new Date(),
): Promise<void> {
  if (!providerId) return;
  const clean = Object.fromEntries(Object.entries(prefs).filter(([, v]) => v !== undefined && v !== null && v !== ""));
  if (!Object.keys(clean).length) return;
  const b = bucket30m(now);
  const src = normalizeTrafficSource(source);
  const prefHash = createHash("sha256").update(JSON.stringify(clean)).digest("hex").slice(0, 10);
  try {
    await db.rentalEvent.createMany({
      data: [
        {
          providerId,
          propertyId: null,
          actorKey,
          type: "DEMAND_UPDATED" as RentalEventType,
          source: src ?? null,
          bucketKey: `dem:${actorKey}:${providerId}:${prefHash}:${b}`,
          payload: clean as Prisma.InputJsonValue,
        },
      ],
      skipDuplicates: true,
    });
  } catch (err) {
    console.warn("[rental:events] demand update insert skipped", err);
  }
}

/** 保留 13 个月（396 天），每日上海时间 03:00–03:59 由 /api/cron/tick 分批清理过期事件（每批 5,000 条） */
export async function purgeExpiredRentalEvents(now = new Date(), force = false): Promise<number> {
  const { hh } = shParts(now);
  if (!force && hh !== 3) return 0;
  const cutoff = new Date(now.getTime() - 396 * 24 * 3600_000);
  try {
    const deleted = await db.$executeRaw`
      DELETE FROM "RentalEvent"
      WHERE "id" IN (
        SELECT "id" FROM "RentalEvent"
        WHERE "createdAt" < ${cutoff}
        LIMIT 5000
      )
    `;
    return Number(deleted) || 0;
  } catch (err) {
    console.warn("[rental:events] purge failed", err);
    return 0;
  }
}
