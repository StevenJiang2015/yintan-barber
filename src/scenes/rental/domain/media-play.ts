import { db } from "@/core/db";
import { env } from "@/core/env";
import { fail } from "@/core/http";
import { signedVideoUrl } from "@/core/media";
import { loadEntitlement, monthKeySh, msUntilNextMonthSh } from "@/core/plan";
import { checkRateLimit, clearQuota, consumeQuota, refundQuota } from "@/core/quota";
import { eventActorKey, recordVideoPlay } from "./events";

/** 同一用户同一视频在该窗口内重复播放不重复计费 */
export const VIDEO_DEDUP_MS = 2 * 3600 * 1000;
/** 缺少时长元数据时的单次估算上限（与上传端 50MB 限制一致） */
export const VIDEO_FALLBACK_MB = 50;

export type VideoPlayFallbackReason = "quota_exceeded" | "plan_lapsed" | "cdn_unavailable";

export type VideoPlayResult =
  | { status: "ok"; url: string; expiresAt: string; billedMb: number }
  | { status: "fallback"; reason: VideoPlayFallbackReason; message: string };

/** 纯函数：按时长 × 码率上限估算单次完整播放的 MB（向上取整） */
export function estimateVideoMb(durationSec: number | null | undefined, maxKbps: number): number {
  if (!durationSec || durationSec <= 0) return VIDEO_FALLBACK_MB;
  return Math.max(1, Math.ceil((durationSec * maxKbps) / 8 / 1024));
}

/** 纯函数：签名有效期 = 视频时长 × 3，夹在 10 分钟 – 2 小时之间 */
export function videoUrlTtlSec(durationSec: number | null | undefined): number {
  const base = (durationSec ?? 0) * 3;
  return Math.min(7200, Math.max(600, base));
}

export function videoMonthBucket(providerId: string, now = new Date()): string {
  return `video:mb:${monthKeySh(now)}:${providerId}`;
}

const FALLBACK_MESSAGES: Record<VideoPlayFallbackReason, string> = {
  quota_exceeded: "该房源本月视频播放额度已用完，可直接预约微信视频实时带看",
  plan_lapsed: "该房源视频暂不可播放，可直接预约微信视频实时带看",
  cdn_unavailable: "视频服务暂不可用，可直接预约微信视频实时带看",
};

const fallback = (reason: VideoPlayFallbackReason): VideoPlayResult => ({ status: "fallback", reason, message: FALLBACK_MESSAGES[reason] });

/**
 * 按次签发房源视频播放地址（视频 CDN 流量三层护栏中的应用层）：
 * 1. 只放行 APPROVED 的 VIDEO 且房源在架；
 * 2. 按用户 + IP 限流防脚本刷签名；
 * 3. 商户套餐 LAPSED → 降级封面；
 * 4. 同用户同视频 2 小时去重，首次播放按「时长 × 码率上限」估算 MB 扣商户月桶，超额回退并降级；
 * 5. 返回短时效 CDN 签名 URL（链接过期即失效，转发无效）。
 */
export async function requestVideoPlay(opts: {
  mediaId: string;
  userId: string;
  ip: string;
  source?: string;
  now?: Date;
}): Promise<VideoPlayResult> {
  const now = opts.now ?? new Date();
  const media = await db.propertyMedia.findUnique({
    where: { id: opts.mediaId },
    select: {
      id: true,
      type: true,
      providerId: true,
      propertyId: true,
      storageKey: true,
      durationSec: true,
      moderationStatus: true,
      property: { select: { active: true } },
    },
  });
  if (!media || media.type !== "VIDEO" || media.moderationStatus !== "APPROVED" || !media.property.active) {
    throw fail(404, "not_found", "视频不存在或已下架");
  }

  await checkRateLimit(`vplay:user:${opts.userId}`, 10, 60_000);
  await checkRateLimit(`vplay:ip:${opts.ip}`, 30, 60_000);

  const ent = await loadEntitlement(media.providerId, db, now);
  if (!ent || ent.state === "LAPSED") return fallback("plan_lapsed");

  const ttlSec = videoUrlTtlSec(media.durationSec);
  const signed = signedVideoUrl(media.storageKey, ttlSec, now);
  if (!signed) return fallback("cdn_unavailable");

  const dedupKey = `vdedup:${opts.userId}:${media.id}`;
  const dedup = await consumeQuota(dedupKey, Number.MAX_SAFE_INTEGER, VIDEO_DEDUP_MS);
  let billedMb = 0;
  if (dedup.count === 1) {
    const mb = estimateVideoMb(media.durationSec, env().VIDEO_MAX_KBPS);
    const bucket = videoMonthBucket(media.providerId, now);
    const res = await consumeQuota(bucket, ent.limits.videoMbMonth, msUntilNextMonthSh(now) + 3 * 24 * 3600 * 1000, mb);
    if (!res.allowed) {
      // 超额：退回本次估算量与去重标记，保证计量 = 实际放行量，且后续重试不会白嫖去重窗口
      await Promise.all([refundQuota(bucket, mb), clearQuota(dedupKey)]);
      return fallback("quota_exceeded");
    }
    billedMb = mb;
    void recordVideoPlay(
      { id: media.id, providerId: media.providerId, propertyId: media.propertyId },
      eventActorKey(opts.userId, opts.ip),
      opts.source,
      now,
    );
  }

  return { status: "ok", url: signed.url, expiresAt: signed.expiresAt.toISOString(), billedMb };
}

/** 商户本月视频流量估算用量（MB）与额度，用于工作台展示与 T+1 对账 */
export async function getVideoUsage(providerId: string, now = new Date()): Promise<{ usedMb: number; limitMb: number } | null> {
  const ent = await loadEntitlement(providerId, db, now);
  if (!ent) return null;
  const row = await db.quotaCounter.findUnique({ where: { key: videoMonthBucket(providerId, now) } });
  const usedMb = row && row.expiresAt.getTime() > now.getTime() ? row.count : 0;
  return { usedMb, limitMb: ent.limits.videoMbMonth };
}
