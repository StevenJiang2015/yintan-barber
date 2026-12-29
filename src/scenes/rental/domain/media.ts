import { imagePresetUrl, videoPosterUrl } from "@/core/media";
import { chineseBigrams } from "@/core/rag";
import type { RentalMediaItem } from "../cards";

export type RawPropertyMedia = {
  id: string;
  type: "IMAGE" | "VIDEO";
  roomTag: string;
  storageKey: string;
  posterKey: string | null;
  hlsUrl: string | null;
  durationSec: number | null;
  caption: string | null;
  aiSummary: string | null;
  transcript?: string | null;
};

/** 转换为前端卡片安全媒体项：列表与详情缩略图统一 WebP，视频直链不经 Next.js 代理 */
export function toRentalMediaItems(rows: readonly RawPropertyMedia[], fallbackCoverKey: string): RentalMediaItem[] {
  return rows.map((m) => {
    if (m.type === "VIDEO") {
      return {
        id: m.id,
        type: "VIDEO",
        roomTag: m.roomTag,
        posterUrl: videoPosterUrl(m.posterKey, fallbackCoverKey, m.caption ?? undefined, "detail"),
        // 视频地址不再随卡片下发（避免进入对话历史被复制传播），播放时由 POST /api/rental/media/[id]/play 按次签发
        url: null,
        durationSec: m.durationSec ?? undefined,
        caption: m.caption ?? undefined,
      };
    }
    return {
      id: m.id,
      type: "IMAGE",
      roomTag: m.roomTag,
      posterUrl: imagePresetUrl(m.storageKey, "detail", m.caption ?? undefined),
      url: imagePresetUrl(m.storageKey, "full", m.caption ?? undefined),
      caption: m.caption ?? undefined,
    };
  });
}

/** 格式化视频时长角标（如 45 → "0:45"） */
export function formatDurationBadge(sec?: number): string {
  if (!sec || sec <= 0) return "实拍";
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export type PropertySearchTextInput = {
  title: string;
  subtitle: string;
  layout: string;
  floorInfo: string;
  orientation: string;
  hasElevator: boolean;
  seaView: boolean;
  amenities: string[];
  highlights: string[];
  description: string;
  community: { name: string; aliases: string[]; hasCentralHeating: boolean; tags: string[] };
  district: { name: string };
  media: readonly { type?: string; caption: string | null; aiSummary: string | null; transcript?: string | null }[];
};

const VOLATILE_TRANSCRIPT_CLAUSE_RE =
  /1[3-9]\d{9}|\d{3,4}[-\s]\d{7,8}|(?:微信|vx|v信|微信号|电话|手机|联系|私信)[\s:：a-zA-Z0-9_-]{0,6}[a-zA-Z0-9_]{5,}|加(?:我|下)?微信|私信我|联系我|打电话|\d+(?:\.\d+)?\s*(?:万元|万|块钱|块|元|rmb|cny)|[¥￥]\s*\d+|(?:急售|挂牌|报价|底价|售价|卖价|卖|日租|月租|短租|租金|只要|仅售|一天|每晚|每天|一晚|一个月).{0,6}[零一二两三四五六七八九十百千万]{2,}|[零一二两三四五六七八九十百千万]+\s*(?:万元|万|块钱|块|元)/i;

/**
 * 脱敏并清洗视频语音转写文本（仅保留稳定房源/配套描述，剔除价格、电话、联系方式与本地演示占位符）。
 * 原始完整 transcript 仍保留在 RentalListingDraft 供商家核对，本函数产出安全写入 PropertyMedia.transcript 供检索。
 */
export function sanitizeTranscriptForSearch(raw: string | null | undefined, maxLen = 2000): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith("（本地演示")) return null;

  const kept = trimmed
    .split(/[，,；;。！？!?\n]+/u)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2 && !VOLATILE_TRANSCRIPT_CLAUSE_RE.test(s));

  if (!kept.length) return null;
  const joined = kept.join("，");
  return joined.length > maxLen ? joined.slice(0, maxLen) : joined;
}

/** 拼接房源基础文本画像（不含视频 transcript，供判断某词是否仅在语音口播中命中） */
export function buildPropertyBaseSearchText(p: PropertySearchTextInput): string {
  const mediaText = p.media
    .map((m) => [m.caption, m.aiSummary].filter(Boolean).join(" "))
    .filter(Boolean)
    .join("；");
  return [
    p.title,
    p.subtitle,
    `${p.district.name} ${p.community.name} ${p.community.aliases.join(" ")}`,
    `${p.layout} ${p.floorInfo} ${p.orientation} ${p.hasElevator ? "有电梯" : "步梯"} ${p.seaView ? "海景 看海" : ""} ${p.community.hasCentralHeating ? "集中供暖 暖气 过冬" : ""}`,
    p.amenities.join(" "),
    p.highlights.join(" "),
    p.community.tags.join(" "),
    p.description,
    mediaText,
  ]
    .filter(Boolean)
    .join(" ");
}

/** 拼接房源纯文本语义画像（含视频 caption/aiSummary/脱敏 transcript，绝不含价格与空档，供 Bigram 混合重排与向量生成） */
export function buildPropertySearchText(p: PropertySearchTextInput): string {
  const transcriptText = p.media
    .map((m) => m.transcript?.trim() ?? "")
    .filter(Boolean)
    .join("；");
  return [buildPropertyBaseSearchText(p), transcriptText].filter(Boolean).join(" ");
}

/**
 * 在房源视频口播转写（transcript）中查找命中的短句。
 * 仅当查询词中有 ≥1 个二元/英文词元（长度 ≥2）不在基础描述中、且确实出现在视频口播里时返回片段，避免重复噪声。
 */
export function findTranscriptMatchSnippet(
  queryText: string,
  media: readonly { type?: string; transcript?: string | null }[],
  baseTextLower: string,
  maxChars = 26,
): string | undefined {
  const qBigrams = chineseBigrams(queryText).filter((g) => g.length >= 2);
  if (!qBigrams.length) return undefined;

  const uniqueGrams = qBigrams.filter((g) => !baseTextLower.includes(g));
  if (!uniqueGrams.length) return undefined;

  let bestClause: string | undefined;
  let bestUniqueHits = 0;
  let bestTotalHits = 0;
  let bestFirstHitIdx = 0;

  for (const m of media) {
    if (m.type && m.type !== "VIDEO") continue;
    const raw = m.transcript?.trim();
    if (!raw) continue;
    const clauses = raw.split(/[，,；;。！？!?\n]+/u);
    for (const rawClause of clauses) {
      const clause = rawClause.trim();
      if (clause.length < 2) continue;
      const lower = clause.toLowerCase();
      let uniqueHits = 0;
      let firstIdx = -1;
      for (const g of uniqueGrams) {
        const idx = lower.indexOf(g);
        if (idx >= 0) {
          uniqueHits += 1;
          if (firstIdx === -1 || idx < firstIdx) firstIdx = idx;
        }
      }
      if (uniqueHits === 0) continue;
      let totalHits = 0;
      for (const g of qBigrams) {
        if (lower.includes(g)) totalHits += 1;
      }
      if (uniqueHits > bestUniqueHits || (uniqueHits === bestUniqueHits && totalHits > bestTotalHits)) {
        bestUniqueHits = uniqueHits;
        bestTotalHits = totalHits;
        bestClause = clause;
        bestFirstHitIdx = Math.max(0, firstIdx);
      }
    }
  }

  if (!bestClause) return undefined;
  if (bestClause.length <= maxChars) return bestClause;

  const windowLen = Math.max(8, maxChars - 2);
  const start = Math.max(0, Math.min(bestClause.length - windowLen, bestFirstHitIdx - Math.floor(windowLen / 3)));
  const end = Math.min(bestClause.length, start + windowLen);
  return `${start > 0 ? "…" : ""}${bestClause.slice(start, end)}${end < bestClause.length ? "…" : ""}`;
}
