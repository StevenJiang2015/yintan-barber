import { randomBytes } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { clientIp, fail, handle, parseBody } from "@/core/http";
import { imagePresetUrl, ossConfigured, signOssPostPolicy } from "@/core/media";
import { monthKeySh } from "@/core/plan";
import { assertProviderAccess } from "@/core/provider";
import { consumeQuota } from "@/core/quota";
import { getSessionUser } from "@/core/session";
import { todaySh } from "@/core/time";
import { providerPosterPrefix, providerVideoPrefix } from "@/scenes/rental/domain/import";

const VIDEO_MIMES: Record<string, string> = {
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/webm": "webm",
};

const IMAGE_MIMES: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/heic": "heic",
};

/** 单视频直传上限 100MB；单图片/封面直传上限 15MB */
export const MAX_VIDEO_UPLOAD_BYTES = 100 * 1024 * 1024;
export const MAX_IMAGE_UPLOAD_BYTES = 15 * 1024 * 1024;

const signSchema = z.object({
  providerId: z.string().min(1),
  kind: z.enum(["video", "image"]),
  mimeType: z.string().trim().min(1).max(64),
  sizeBytes: z.number().int().positive("文件大小无效"),
  filename: z.string().trim().max(160).optional(),
});

/**
 * 签发阿里云 OSS 客户端 PostObject 直传凭证（严禁 Next.js 代理音视频流量）。
 * - 视频统一落入私有前缀 providers/{providerId}/videos/{yyyyMM}/...
 * - 封面与多图统一落入公开/Policy 放行前缀 providers/{providerId}/posters/{yyyyMM}/...
 * - 未配置 OSS 凭据时返回 mode="mock" 供本地开发与演示无缝走完草稿流程。
 */
export const POST = handle(async (req: NextRequest) => {
  const user = await getSessionUser();
  if (!user) throw fail(401, "no_session", "请先刷新页面建立会话");

  const body = await parseBody(req, signSchema);
  const ip = clientIp(req);

  await assertProviderAccess({
    providerId: body.providerId,
    userId: user.id,
    targetType: "Provider",
    targetId: body.providerId,
    action: "media.upload_sign",
    ip,
  });

  const mime = body.mimeType.toLowerCase();
  const ext = body.kind === "video" ? VIDEO_MIMES[mime] : IMAGE_MIMES[mime];
  if (!ext) {
    throw fail(
      400,
      "bad_mime",
      body.kind === "video" ? "仅支持 MP4 / MOV / WebM 格式视频" : "仅支持 JPG / PNG / WebP / HEIC 格式图片",
    );
  }

  const maxBytes = body.kind === "video" ? MAX_VIDEO_UPLOAD_BYTES : MAX_IMAGE_UPLOAD_BYTES;
  if (body.sizeBytes > maxBytes) {
    throw fail(
      400,
      "file_too_large",
      body.kind === "video" ? "单个视频不能超过 100MB" : "单张图片不能超过 15MB",
    );
  }

  const dailyLimit = body.kind === "video" ? 60 : 300;
  const quota = await consumeQuota(
    `upload:sign:${todaySh()}:${body.kind}:${body.providerId}`,
    dailyLimit,
    25 * 3600 * 1000,
  );
  if (!quota.allowed) {
    throw fail(429, "rate_limited", "今日上传次数已达上限，请明天再试或联系管理员");
  }

  const prefix = body.kind === "video" ? providerVideoPrefix(body.providerId) : providerPosterPrefix(body.providerId);
  const stamp = `${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`;
  const objectKey = `${prefix}${monthKeySh()}/${stamp}.${ext}`;

  if (!ossConfigured(body.kind)) {
    return NextResponse.json({
      mode: "mock" as const,
      objectKey,
      upload: null,
      previewUrl: body.kind === "image" ? imagePresetUrl(objectKey, "thumb") : null,
    });
  }

  const upload = signOssPostPolicy({
    kind: body.kind,
    objectKey,
    mimeType: mime,
    maxBytes,
    ttlSec: 900,
  });
  if (!upload) {
    throw fail(500, "oss_unavailable", "OSS 签名初始化失败");
  }

  return NextResponse.json({
    mode: "oss" as const,
    objectKey,
    upload,
    previewUrl: body.kind === "image" ? imagePresetUrl(objectKey, "thumb") : null,
  });
});
