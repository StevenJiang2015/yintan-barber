import { after, NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import type { RentalDraftStatus } from "@/generated/prisma/client";
import { db } from "@/core/db";
import { clientIp, fail, handle, parseBody } from "@/core/http";
import { enqueue } from "@/core/jobs";
import { videoPosterUrl } from "@/core/media";
import { assertProviderAccess } from "@/core/provider";
import { getSessionUser } from "@/core/session";
import { runDueJobs } from "@/scenes";
import { DEFAULT_CITY_ID } from "@/scenes/rental/domain/discovery";
import { sanitizeDraftPayload } from "@/scenes/rental/domain/draft-extract";
import { providerPosterPrefix, providerVideoPrefix } from "@/scenes/rental/domain/import";

const createDraftSchema = z.object({
  providerId: z.string().min(1),
  cityId: z.string().trim().min(1).max(32).optional(),
  videoKey: z.string().trim().min(1).max(260).nullable().optional(),
  posterKey: z.string().trim().min(1).max(260).nullable().optional(),
  videoDurationSec: z.number().int().min(1).max(180, "视频时长不能超过 3 分钟").nullable().optional(),
  videoWidth: z.number().int().min(1).max(8000).nullable().optional(),
  videoHeight: z.number().int().min(1).max(8000).nullable().optional(),
  extraImageKeys: z.array(z.string().trim().min(1).max(260)).max(9, "最多附带 9 张照片").optional(),
  merchantNote: z.string().trim().max(2000).nullable().optional(),
  sourceType: z.enum(["h5", "cli"]).optional(),
});

const VALID_STATUSES = new Set<RentalDraftStatus>([
  "QUEUED",
  "EXTRACTING",
  "READY",
  "FAILED",
  "PUBLISHED",
  "DISCARDED",
]);

function assertSafeKeyPrefix(key: string, expectedPrefix: string, label: string) {
  if (key.includes("..") || !key.startsWith(expectedPrefix)) {
    throw fail(400, "bad_key", `${label}路径不合法，仅允许本商户上传目录`);
  }
}

/** 查询当前商户极速录房草稿列表 */
export const GET = handle(async (req: NextRequest) => {
  const user = await getSessionUser();
  if (!user) throw fail(401, "no_session", "请先刷新页面建立会话");

  const providerId = req.nextUrl.searchParams.get("providerId")?.trim();
  if (!providerId) throw fail(400, "bad_request", "缺少 providerId");

  const access = await assertProviderAccess({
    providerId,
    userId: user.id,
    targetType: "Provider",
    targetId: providerId,
    action: "draft.list",
    ip: clientIp(req),
  });

  const statusParam = req.nextUrl.searchParams.get("status")?.trim();
  let statuses: RentalDraftStatus[];
  if (statusParam === "ALL") {
    statuses = ["QUEUED", "EXTRACTING", "READY", "FAILED", "PUBLISHED"];
  } else if (statusParam) {
    statuses = statusParam
      .split(",")
      .map((s) => s.trim().toUpperCase() as RentalDraftStatus)
      .filter((s) => VALID_STATUSES.has(s));
    if (!statuses.length) statuses = ["QUEUED", "EXTRACTING", "READY", "FAILED"];
  } else {
    statuses = ["QUEUED", "EXTRACTING", "READY", "FAILED"];
  }

  const rows = await db.rentalListingDraft.findMany({
    where: {
      providerId,
      status: { in: statuses },
      ...(access.role === "STAFF" ? { createdByUserId: user.id } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: 40,
  });

  const drafts = rows.map((r) => {
    const payload = sanitizeDraftPayload(r.draftPayload);
    return {
      id: r.id,
      providerId: r.providerId,
      cityId: r.cityId,
      status: r.status,
      extractionMode: r.extractionMode,
      hasVideo: Boolean(r.videoKey),
      posterUrl: videoPosterUrl(r.posterKey, r.extraImageKeys[0], payload.title ?? "草稿封面", "thumb"),
      titlePreview: payload.title || payload.communityMention || (r.merchantNote?.slice(0, 24) ?? "待识别房源"),
      missingCount: payload.missingFields.length,
      missingFields: payload.missingFields,
      errorMessage: r.errorMessage,
      publishedPropertyId: r.publishedPropertyId,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    };
  });

  return NextResponse.json({ drafts });
});

/** 创建极速录房草稿并事务入队 rental.extract_listing_draft，响应后通过 after() 秒级触发解析 */
export const POST = handle(async (req: NextRequest) => {
  const user = await getSessionUser();
  if (!user) throw fail(401, "no_session", "请先刷新页面建立会话");

  const body = await parseBody(req, createDraftSchema);
  const ip = clientIp(req);

  await assertProviderAccess({
    providerId: body.providerId,
    userId: user.id,
    targetType: "Provider",
    targetId: body.providerId,
    action: "draft.create",
    ip,
  });

  const videoKey = body.videoKey ?? null;
  const posterKey = body.posterKey ?? null;
  const extraImageKeys = body.extraImageKeys ?? [];
  const merchantNote = body.merchantNote?.trim() || null;

  if (!videoKey && !merchantNote) {
    throw fail(400, "bad_request", "请至少上传一条实拍视频或填写房源说明文案");
  }

  const videoPrefix = providerVideoPrefix(body.providerId);
  const posterPrefix = providerPosterPrefix(body.providerId);
  if (videoKey) assertSafeKeyPrefix(videoKey, videoPrefix, "视频");
  if (posterKey) assertSafeKeyPrefix(posterKey, posterPrefix, "封面");
  for (const key of extraImageKeys) {
    assertSafeKeyPrefix(key, posterPrefix, "图片");
  }

  const provider = await db.provider.findUnique({
    where: { id: body.providerId },
    select: { cityId: true },
  });
  if (provider?.cityId && body.cityId && body.cityId !== provider.cityId) {
    throw fail(400, "bad_city", `所选城市（${body.cityId}）与商户所属城市（${provider.cityId}）不一致`);
  }
  const cityId = provider?.cityId || body.cityId || DEFAULT_CITY_ID;

  const draft = await db.$transaction(async (tx) => {
    const created = await tx.rentalListingDraft.create({
      data: {
        providerId: body.providerId,
        createdByUserId: user.id,
        cityId,
        status: "QUEUED",
        sourceType: body.sourceType ?? "h5",
        videoKey,
        posterKey,
        videoDurationSec: body.videoDurationSec ?? null,
        videoWidth: body.videoWidth ?? null,
        videoHeight: body.videoHeight ?? null,
        extraImageKeys,
        merchantNote,
      },
    });
    await enqueue(tx, "rental.extract_listing_draft", { draftId: created.id });
    return created;
  });

  after(async () => {
    await runDueJobs(5).catch((err) => console.warn("[draft:create] after runDueJobs failed", err));
  });

  return NextResponse.json(
    {
      draft: {
        id: draft.id,
        status: draft.status,
        extractionMode: draft.extractionMode,
        posterUrl: videoPosterUrl(draft.posterKey, draft.extraImageKeys[0], "草稿封面", "thumb"),
        createdAt: draft.createdAt.toISOString(),
      },
    },
    { status: 201 },
  );
});
