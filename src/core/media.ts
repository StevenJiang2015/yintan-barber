// 统一媒体地址封装：图片分级缩放（OSS / 外部图库 / 内置占位图）+ 视频与封面直链。
// 严禁经过 Next.js 服务端代理图片或视频流量；视频封面一律走 WebP 缩略图。
import { createHash, createHmac, randomBytes } from "node:crypto";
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
  if (process.env.DEMO_MODE === "true" && key.replace(/^\/+/, "").startsWith("providers/")) {
    const local = localDemoVideoUrl(key);
    if (local) return local;
  }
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

let warnedOssDirectFallback = false;

/**
 * 按次签发视频播放地址（视频私有读 + 短时效签名，链接过期即失效，杜绝永久直链被转发盗刷）。
 * 优先级：
 * 1. 已配置 MEDIA_CDN_AUTH_KEY 且有 MEDIA_BASE_URL：CDN A 型鉴权 URL，实际过期时间 = now + ttlSec；
 * 2. 未配置 CDN 鉴权（或无 MEDIA_BASE_URL）但已配置 OSS 视频桶：直接回退签发 OSS V1 临时只读 GET URL（非 DEMO 打一次告警）；
 * 3. 否则仅 DEMO_MODE 返回演示外链或 `public/` 下的本地视频文件；生产返回 null 由调用方降级为封面。
 */
export function signedVideoUrl(key: string, ttlSec: number, now = new Date()): SignedVideo | null {
  const e = env();
  const expiresAt = new Date(now.getTime() + ttlSec * 1000);
  const external = /^https?:\/\//.test(key);
  if (e.MEDIA_CDN_AUTH_KEY && !external) {
    const raw = videoUrl(key);
    if (raw) {
      // 控制台有效时长固定，回拨 timestamp 使「timestamp + 控制台时长」恰好等于期望过期时间
      const ts = Math.floor(now.getTime() / 1000) + ttlSec - e.MEDIA_CDN_AUTH_TTL;
      return { url: signCdnTypeA(raw, e.MEDIA_CDN_AUTH_KEY, ts, randomBytes(8).toString("hex")), expiresAt };
    }
  }
  if (!external && ossConfigured("video")) {
    const ossUrl = signOssGetUrl({ objectKey: key, kind: "video", ttlSec, now });
    if (ossUrl) {
      if (!e.demo && !warnedOssDirectFallback) {
        warnedOssDirectFallback = true;
        console.warn("[media] 未配置 MEDIA_CDN_AUTH_KEY / MEDIA_BASE_URL，视频播放正在回退为 OSS 私有直连临时签名（接入 CDN 后可降本并启用日封顶）");
      }
      return { url: ossUrl, expiresAt };
    }
  }
  if (!e.demo) return null;
  const raw = videoUrl(key) ?? localDemoVideoUrl(key);
  return raw ? { url: raw, expiresAt } : null;
}

/** 视频首帧封面图 URL（列表默认 360px WebP，杜绝列表页加载 <video>） */
export function videoPosterUrl(posterKey?: string | null, fallbackKey?: string, label?: string, preset: ImagePreset = "thumb"): string {
  const key = posterKey || fallbackKey || "media/video-poster.jpg";
  return imagePresetUrl(key, preset, label);
}

// ═══════════════════════ 阿里云 OSS 直传 PostPolicy 与私有读临时签名 ═══════════════════════

export type OssMediaKind = "video" | "image";

export type OssPostUploadSpec = {
  method: "POST";
  url: string;
  fields: Record<string, string>;
  expiresAt: string;
};

type ResolvedOssConfig = {
  bucket: string;
  host: string;
  ak: string;
  sk: string;
};

function resolveOssConfig(kind: OssMediaKind): ResolvedOssConfig | null {
  const e = env();
  const bucket = (kind === "image" && e.OSS_IMAGE_BUCKET ? e.OSS_IMAGE_BUCKET : e.OSS_BUCKET).trim();
  const ak = e.OSS_ACCESS_KEY_ID.trim();
  const sk = e.OSS_ACCESS_KEY_SECRET.trim();
  if (!bucket || !ak || !sk) return null;
  const endpoint = (e.OSS_ENDPOINT.trim() || `${e.OSS_REGION.trim() || "oss-cn-qingdao"}.aliyuncs.com`)
    .replace(/^https?:\/\//, "")
    .replace(/\/$/, "");
  const host = endpoint.startsWith(`${bucket}.`) ? endpoint : `${bucket}.${endpoint}`;
  return { bucket, host, ak, sk };
}

function encodeOssKeyPath(key: string): string {
  return key
    .replace(/^\/+/, "")
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
}

/** 当前环境是否已配置对应类型的真实阿里云 OSS 凭据（未配置时自动走 mock 上传模式） */
export function ossConfigured(kind: OssMediaKind = "video"): boolean {
  return resolveOssConfig(kind) !== null;
}

/**
 * 签发阿里云 OSS PostObject 客户端直传策略（纯函数签名，严禁服务端中转大文件流量）。
 * 策略内锁死唯一 objectKey、Content-Type 与 content-length-range 上限，防止越权覆盖或超传。
 */
export function signOssPostPolicy(opts: {
  kind: OssMediaKind;
  objectKey: string;
  mimeType: string;
  maxBytes: number;
  ttlSec?: number;
  now?: Date;
}): OssPostUploadSpec | null {
  const cfg = resolveOssConfig(opts.kind);
  if (!cfg) return null;
  const now = opts.now ?? new Date();
  const expiresAt = new Date(now.getTime() + (opts.ttlSec ?? 900) * 1000);
  const cleanKey = opts.objectKey.replace(/^\/+/, "");
  const policyObj = {
    expiration: expiresAt.toISOString(),
    conditions: [
      { bucket: cfg.bucket },
      ["eq", "$key", cleanKey],
      ["eq", "$Content-Type", opts.mimeType],
      ["eq", "$success_action_status", "200"],
      ["content-length-range", 1, Math.max(1, Math.floor(opts.maxBytes))],
    ],
  };
  const policy = Buffer.from(JSON.stringify(policyObj)).toString("base64");
  const signature = createHmac("sha1", cfg.sk).update(policy).digest("base64");
  return {
    method: "POST",
    url: `https://${cfg.host}`,
    fields: {
      key: cleanKey,
      policy,
      OSSAccessKeyId: cfg.ak,
      signature,
      success_action_status: "200",
      "Content-Type": opts.mimeType,
    },
    expiresAt: expiresAt.toISOString(),
  };
}

/**
 * 签发阿里云 OSS V1 临时只读 GET URL（供私有视频 Bucket 给百炼 ASR / VLM 拉取或关键帧截帧使用）。
 * 支持附带 x-oss-process 参数（如 video/snapshot,t_5000,f_jpg,w_750,m_fast）。
 */
export function signOssGetUrl(opts: {
  objectKey: string;
  kind?: OssMediaKind;
  ttlSec?: number;
  process?: string;
  now?: Date;
}): string | null {
  const cfg = resolveOssConfig(opts.kind ?? "video");
  if (!cfg) return null;
  const now = opts.now ?? new Date();
  const expires = Math.floor(now.getTime() / 1000) + (opts.ttlSec ?? 900);
  const cleanKey = opts.objectKey.replace(/^\/+/, "");
  const canonicalResource = opts.process
    ? `/${cfg.bucket}/${cleanKey}?x-oss-process=${opts.process}`
    : `/${cfg.bucket}/${cleanKey}`;
  const stringToSign = `GET\n\n\n${expires}\n${canonicalResource}`;
  const signature = createHmac("sha1", cfg.sk).update(stringToSign).digest("base64");
  const qs = new URLSearchParams({
    OSSAccessKeyId: cfg.ak,
    Expires: String(expires),
    Signature: signature,
  });
  if (opts.process) qs.set("x-oss-process", opts.process);
  return `https://${cfg.host}/${encodeOssKeyPath(cleanKey)}?${qs.toString()}`;
}

/** 服务端/离线 CLI 专用：直接 PUT Buffer 到阿里云 OSS（复用最小权限 RAM AK，无需额外 SDK） */
export async function uploadBufferToOss(opts: {
  kind: OssMediaKind;
  objectKey: string;
  buffer: Buffer;
  contentType: string;
}): Promise<{ ok: boolean; url?: string }> {
  const cfg = resolveOssConfig(opts.kind);
  if (!cfg) return { ok: false };
  const cleanKey = opts.objectKey.replace(/^\/+/, "");
  const date = new Date().toUTCString();
  const stringToSign = `PUT\n\n${opts.contentType}\n${date}\n/${cfg.bucket}/${cleanKey}`;
  const signature = createHmac("sha1", cfg.sk).update(stringToSign).digest("base64");
  const url = `https://${cfg.host}/${encodeOssKeyPath(cleanKey)}`;
  const res = await fetch(url, {
    method: "PUT",
    headers: {
      Date: date,
      "Content-Type": opts.contentType,
      Authorization: `OSS ${cfg.ak}:${signature}`,
    },
    body: new Uint8Array(opts.buffer),
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`OSS 上传失败 (${res.status}): ${body.slice(0, 200)}`);
  }
  return { ok: true, url };
}

/** 服务端/离线 CLI 专用：通过 V1 签名 HEAD 检查 OSS 对象是否已存在及字节大小（用于幂等增量同步） */
export async function headOssObject(opts: {
  kind: OssMediaKind;
  objectKey: string;
}): Promise<{ exists: boolean; contentLength: number | null }> {
  const cfg = resolveOssConfig(opts.kind);
  if (!cfg) return { exists: false, contentLength: null };
  const cleanKey = opts.objectKey.replace(/^\/+/, "");
  const date = new Date().toUTCString();
  const stringToSign = `HEAD\n\n\n${date}\n/${cfg.bucket}/${cleanKey}`;
  const signature = createHmac("sha1", cfg.sk).update(stringToSign).digest("base64");
  const url = `https://${cfg.host}/${encodeOssKeyPath(cleanKey)}`;
  const res = await fetch(url, {
    method: "HEAD",
    headers: {
      Date: date,
      Authorization: `OSS ${cfg.ak}:${signature}`,
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 404) return { exists: false, contentLength: null };
  if (!res.ok) {
    throw new Error(`OSS HEAD 失败 (${res.status}): ${cleanKey}`);
  }
  const lenHeader = res.headers.get("content-length");
  const contentLength = lenHeader !== null && /^\d+$/.test(lenHeader) ? Number(lenHeader) : null;
  return { exists: true, contentLength };
}
