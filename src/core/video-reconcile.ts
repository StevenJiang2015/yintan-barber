import { cdnDomainTrafficBytes, aliyunConfigured } from "./adapters/aliyun";
import { postWecom } from "./adapters/notifier";
import { db } from "./db";
import { env } from "./env";
import { monthKeySh } from "./plan";
import { consumeQuota } from "./quota";
import { shParts, todaySh } from "./time";

/** CDN 实际流量超出估算的告警阈值（实际 > 估算 × 1.3 + 1GB） */
export const RECONCILE_RATIO = 1.3;
const SLACK_MB = 1024;

export type ReconcileDecision = { alert: boolean; ratio: number | null };

/** 纯函数：只在「实际明显大于估算」时告警（低估 = 存在绕过计量的流量；高估只是计量偏保守） */
export function evaluateReconcile(estimatedMb: number, actualMb: number): ReconcileDecision {
  const ratio = estimatedMb > 0 ? actualMb / estimatedMb : null;
  return { alert: actualMb > estimatedMb * RECONCILE_RATIO + SLACK_MB, ratio };
}

/** 本月（上海时区）全部商户视频估算 MB 之和 */
export async function sumEstimatedVideoMb(now = new Date()): Promise<number> {
  const rows = await db.$queryRaw<{ total: bigint | number | null }[]>`
    SELECT COALESCE(SUM("count"), 0) AS total FROM "QuotaCounter"
    WHERE "key" LIKE ${`video:mb:${monthKeySh(now)}:%`} AND "expiresAt" > NOW()
  `;
  return Number(rows[0]?.total ?? 0);
}

/** 上海时区本月 1 日 0 点（UTC Date） */
function monthStartSh(now: Date): Date {
  const p = shParts(now);
  return new Date(Date.UTC(p.y, p.m - 1, 1) - 8 * 3600 * 1000);
}

/**
 * 一期 T+1 对账（每日 10 点后首次 tick 执行一次）：阿里云 CDN 用量 API 只能按域名查询，
 * 因此用「本月域名总流量」对比「Σ 商户估算 MB」，实际明显偏大时推送运维企微群。
 * 二期再用 CDN 离线日志按 providers/{id}/ 路径聚合到商户粒度。
 */
export async function runVideoReconcile(now = new Date()): Promise<{ ran: boolean; estimatedMb?: number; actualMb?: number; alert?: boolean; error?: string }> {
  const e = env();
  if (!e.MEDIA_CDN_AUTH_KEY || !e.MEDIA_BASE_URL || !aliyunConfigured()) return { ran: false };
  if (shParts(now).hh < 10) return { ran: false };
  const gate = await consumeQuota(`video:reconcile:${todaySh(now)}`, 1, 25 * 3600 * 1000);
  if (gate.count !== 1) return { ran: false };

  try {
    const domain = new URL(e.MEDIA_BASE_URL).host;
    const [estimatedMb, bytes] = await Promise.all([sumEstimatedVideoMb(now), cdnDomainTrafficBytes(domain, monthStartSh(now), now)]);
    const actualMb = Math.round(bytes / 1024 / 1024);
    const d = evaluateReconcile(estimatedMb, actualMb);
    if (d.alert) {
      const text = `【视频流量对账告警】${monthKeySh(now)} CDN 实际 ${actualMb} MB，商户估算合计 ${estimatedMb} MB（${d.ratio ? d.ratio.toFixed(2) : "∞"} 倍）。可能存在绕过签名的访问或码率超限，请检查 CDN 鉴权/防盗链配置与离线日志。`;
      if (e.OPS_WECOM_WEBHOOK) await postWecom(e.OPS_WECOM_WEBHOOK, text);
      else console.warn(`[video-reconcile] ${text}`);
    }
    return { ran: true, estimatedMb, actualMb, alert: d.alert };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    console.warn("[video-reconcile] failed", error);
    return { ran: true, error };
  }
}
