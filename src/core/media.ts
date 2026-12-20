// 统一媒体地址封装：图片分级缩放（OSS / 外部图库 / 内置占位图）+ 视频与封面直链。
// 严禁经过 Next.js 服务端代理图片或视频流量；视频封面一律走 WebP 缩略图。
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { env } from "./env";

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

/**
 * 阿里云 CDN A 型鉴权签名（纯函数）：
 * auth_key = {timestamp}-{rand}-{uid}-{md5("URI-timestamp-rand-uid-PrivateKey")}，
 * CDN 侧判定过期时间 = timestamp + 控制台配置的有效时长。
 */
export function signCdnTypeA(url: string, privateKey: string, timestampSec: number, rand: string, uid = "0"): string {
  const u = new URL(url);
  const hash = createHash("md5").update(`${u.pathname}-${timestampSec}-${rand}-${uid}-${privateKey}`).digest("hex");
  u.searchParams.set("auth_key", `${timestampSec}-${rand}-${uid}-${hash}`);
  return u.toString();
}

/**
 * Demo 本地视频：未配置 MEDIA_BASE_URL 且处于 DEMO_MODE 时，允许把 OSS key 对应的文件放在 `public/<key>`，
 * 由 Next.js 静态托管并支持 Range（读取 `/<key>`）。只接受安全路径且文件确实存在时才返回，否则为 null（前端降级）。
 */
export function localDemoVideoUrl(key: string, publicDir = path.join(process.cwd(), "public")): string | null {
  const clean = key.replace(/^\/+/, "");
  if (!clean || clean.includes("..") || !/^[\w\-./]+$/.test(clean)) return null;
  const file = path.join(publicDir, clean);
  if (!file.startsWith(publicDir + path.sep) || !existsSync(file)) return null;
  return `/${clean}`;
}

export type SignedVideo = { url: string; expiresAt: Date };

/**
 * 按次签发视频播放地址（视频私有读 + CDN URL 鉴权，链接过期即失效，杜绝永久直链被转发盗刷）。
 * - 已配置 MEDIA_CDN_AUTH_KEY：OSS key 拼 CDN 域名后签名，实际过期时间 = now + ttlSec；
 * - 未配置签名 Key：仅 DEMO_MODE 返回直链（演示外链、配置了 MEDIA_BASE_URL 的地址，或 `public/` 下的本地视频文件），生产返回 null 由调用方降级为封面。
 */
export function signedVideoUrl(key: string, ttlSec: number, now = new Date()): SignedVideo | null {
  const e = env();
  const expiresAt = new Date(now.getTime() + ttlSec * 1000);
  const external = /^https?:\/\//.test(key);
  if (!e.MEDIA_CDN_AUTH_KEY || external) {
    if (!e.demo) return null;
    const raw = videoUrl(key) ?? localDemoVideoUrl(key);
    return raw ? { url: raw, expiresAt } : null;
  }
  const raw = videoUrl(key);
  if (!raw) return null;
  // 控制台有效时长固定，回拨 timestamp 使「timestamp + 控制台时长」恰好等于期望过期时间
  const ts = Math.floor(now.getTime() / 1000) + ttlSec - e.MEDIA_CDN_AUTH_TTL;
  return { url: signCdnTypeA(raw, e.MEDIA_CDN_AUTH_KEY, ts, randomBytes(8).toString("hex")), expiresAt };
}

/** 视频首帧封面图 URL（列表默认 360px WebP，杜绝列表页加载 <video>） */
export function videoPosterUrl(posterKey?: string | null, fallbackKey?: string, label?: string, preset: ImagePreset = "thumb"): string {
  const key = posterKey || fallbackKey || "media/video-poster.jpg";
  return imagePresetUrl(key, preset, label);
}
