import { imagePresetUrl, videoPosterUrl } from "@/core/media";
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

/** 拼接房源纯文本语义画像（含视频 caption/aiSummary，绝不含价格与空档，供 Bigram 混合重排与向量生成） */
export function buildPropertySearchText(p: {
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
  media: readonly { caption: string | null; aiSummary: string | null }[];
}): string {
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
