// 统一媒体地址封装：图片分级缩放（OSS / 外部图库 / 内置占位图）+ 视频与封面直链。
// 严禁经过 Next.js 服务端代理图片或视频流量；视频封面一律走 WebP 缩略图。

export const IMAGE_PRESETS = {
  thumb: 360,
  detail: 750,
  full: 1440,
} as const;

export type ImagePreset = keyof typeof IMAGE_PRESETS;

function mediaBaseUrl(): string {
  return (process.env.MEDIA_BASE_URL || process.env.IMAGE_BASE_URL || "").replace(/\/$/, "");
}

function imageBaseUrl(): string {
  return (process.env.IMAGE_BASE_URL || process.env.MEDIA_BASE_URL || "").replace(/\/$/, "");
}

/**
 * 图片地址：key 可以是 http(s) 完整地址（外部图库，按宽度参数缩放）、OSS 对象 key（配置 IMAGE_BASE_URL 后走 OSS 图片处理），
 * 其余情况使用内置 SVG 占位图（/api/placeholder）。
 */
export function imageUrl(key: string, width = 400, label?: string): string {
  if (/^https?:\/\//.test(key)) {
    const url = new URL(key);
    url.searchParams.set("w", String(width)); // 前端放大图片时会把 w=400 替换成更大的宽度
    return url.toString();
  }
  const base = imageBaseUrl();
  if (base) return `${base}/${key.replace(/^\//, "")}?x-oss-process=image/resize,w_${width}/format,webp`;
  const q = new URLSearchParams({ k: key, w: String(width) });
  if (label) q.set("t", label);
  return `/api/placeholder?${q.toString()}`;
}

/** 按预设档位输出图片 URL（列表 360 / 详情 750 / 放大 1440） */
export function imagePresetUrl(key: string, preset: ImagePreset = "thumb", label?: string): string {
  return imageUrl(key, IMAGE_PRESETS[preset], label);
}

/** 视频直链：外部 http(s) 原样返回；OSS key 拼接 CDN 域名；未配置 CDN 时返回 null（由前端降级展示封面） */
export function videoUrl(key: string): string | null {
  if (!key) return null;
  if (/^https?:\/\//.test(key)) return key;
  const base = mediaBaseUrl();
  if (!base) return null;
  return `${base}/${key.replace(/^\//, "")}`;
}

/** 视频首帧封面图 URL（列表默认 360px WebP，杜绝列表页加载 <video>） */
export function videoPosterUrl(posterKey?: string | null, fallbackKey?: string, label?: string, preset: ImagePreset = "thumb"): string {
  const key = posterKey || fallbackKey || "media/video-poster.jpg";
  return imagePresetUrl(key, preset, label);
}
