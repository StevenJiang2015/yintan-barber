import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/core/db";
import { clientIp, fail, handle, parseBody } from "@/core/http";
import { cancelJobs } from "@/core/jobs";
import { imagePresetUrl, signedVideoUrl, signOssGetUrl, videoPosterUrl } from "@/core/media";
import { assertProviderAccess } from "@/core/provider";
import { getSessionUser } from "@/core/session";
import { mergeDraftPayload, sanitizeDraftPayload, type RentalDraftPayload } from "@/scenes/rental/domain/draft-extract";
import { providerPosterPrefix } from "@/scenes/rental/domain/import";

const patchDraftSchema = z.object({
  merchantNote: z.string().trim().max(2000).nullable().optional(),
  extraImageKeys: z.array(z.string().trim().min(1).max(260)).max(9).optional(),
  draftPayload: z.record(z.string(), z.unknown()).optional(),
});

/** 查询单条草稿详情（核对确认页主接口：含私有视频短时效预览 URL 与本城小区下拉列表） */
export const GET = handle(async (req: NextRequest, context: { params: Promise<{ id: string }> }) => {
  const user = await getSessionUser();
  if (!user) throw fail(401, "no_session", "请先刷新页面建立会话");

  const { id } = await context.params;
  const draft = await db.rentalListingDraft.findUnique({ where: { id } });
  if (!draft) throw fail(404, "not_found", "草稿不存在");

  const access = await assertProviderAccess({
    providerId: draft.providerId,
    userId: user.id,
    targetType: "RentalListingDraft",
    targetId: draft.id,
    action: "draft.read",
    ip: clientIp(req),
  });
  if (access.role === "STAFF" && draft.createdByUserId !== user.id) {
    throw fail(403, "forbidden", "仅可查看自己创建的录房草稿");
  }

  const communityRows = await db.community.findMany({
    where: { cityId: draft.cityId },
    orderBy: [{ district: { sort: "asc" } }, { name: "asc" }],
    select: { id: true, districtId: true, name: true, district: { select: { name: true } } },
  });

  const validIds = new Set(communityRows.map((c) => c.id));
  const payload = sanitizeDraftPayload(draft.draftPayload, validIds);
  const videoPreviewUrl = draft.videoKey
    ? (signedVideoUrl(draft.videoKey, 900)?.url ?? signOssGetUrl({ objectKey: draft.videoKey, kind: "video", ttlSec: 900 }))
    : null;

  return NextResponse.json({
    draft: {
      id: draft.id,
      providerId: draft.providerId,
      cityId: draft.cityId,
      status: draft.status,
      extractionMode: draft.extractionMode,
      hasVideo: Boolean(draft.videoKey),
      videoPreviewUrl,
      posterUrl: videoPosterUrl(draft.posterKey, draft.extraImageKeys[0], payload.title ?? "草稿封面", "detail"),
      extraImageUrls: draft.extraImageKeys.map((k) => imagePresetUrl(k, "thumb")),
      merchantNote: draft.merchantNote,
      transcript: draft.transcript,
      draftPayload: payload,
      costMicroCny: draft.costMicroCny,
      extractMs: draft.extractMs,
      errorMessage: draft.errorMessage,
      publishedPropertyId: draft.publishedPropertyId,
      createdAt: draft.createdAt.toISOString(),
      updatedAt: draft.updatedAt.toISOString(),
    },
    communities: communityRows.map((c) => ({
      id: c.id,
      districtId: c.districtId,
      name: c.name,
      districtName: c.district.name,
    })),
  });
});

/** 暂存/编辑草稿（允许 READY 或 FAILED；自动重算 missingFields，FAILED 手动编辑后转为 READY） */
export const PATCH = handle(async (req: NextRequest, context: { params: Promise<{ id: string }> }) => {
  const user = await getSessionUser();
  if (!user) throw fail(401, "no_session", "请先刷新页面建立会话");

  const { id } = await context.params;
  const draft = await db.rentalListingDraft.findUnique({ where: { id } });
  if (!draft) throw fail(404, "not_found", "草稿不存在");

  const access = await assertProviderAccess({
    providerId: draft.providerId,
    userId: user.id,
    targetType: "RentalListingDraft",
    targetId: draft.id,
    action: "draft.update",
    ip: clientIp(req),
  });
  if (access.role === "STAFF" && draft.createdByUserId !== user.id) {
    throw fail(403, "forbidden", "仅可编辑自己创建的录房草稿");
  }

  if (draft.status !== "READY" && draft.status !== "FAILED") {
    throw fail(409, "invalid_state", "当前草稿状态不支持编辑");
  }

  const body = await parseBody(req, patchDraftSchema);
  const posterPrefix = providerPosterPrefix(draft.providerId);
  if (body.extraImageKeys) {
    for (const k of body.extraImageKeys) {
      if (k.includes("..") || !k.startsWith(posterPrefix)) {
        throw fail(400, "bad_key", "图片路径不合法");
      }
    }
  }

  const communities = await db.community.findMany({ where: { cityId: draft.cityId }, select: { id: true } });
  const validIds = new Set(communities.map((c) => c.id));

  const nextPayload = body.draftPayload
    ? mergeDraftPayload(draft.draftPayload, body.draftPayload as Partial<RentalDraftPayload>, validIds)
    : sanitizeDraftPayload(draft.draftPayload, validIds);

  const updated = await db.rentalListingDraft.update({
    where: { id: draft.id },
    data: {
      status: "READY",
      errorMessage: null,
      ...(body.merchantNote !== undefined ? { merchantNote: body.merchantNote } : {}),
      ...(body.extraImageKeys !== undefined ? { extraImageKeys: body.extraImageKeys } : {}),
      draftPayload: nextPayload as unknown as Prisma.InputJsonValue,
    },
  });

  return NextResponse.json({
    draft: {
      id: updated.id,
      status: updated.status,
      draftPayload: nextPayload,
      updatedAt: updated.updatedAt.toISOString(),
    },
  });
});

/** 废弃草稿（软删为 DISCARDED 并取消未执行解析任务） */
export const DELETE = handle(async (req: NextRequest, context: { params: Promise<{ id: string }> }) => {
  const user = await getSessionUser();
  if (!user) throw fail(401, "no_session", "请先刷新页面建立会话");

  const { id } = await context.params;
  const draft = await db.rentalListingDraft.findUnique({
    where: { id },
    select: { id: true, providerId: true, status: true, createdByUserId: true },
  });
  if (!draft) throw fail(404, "not_found", "草稿不存在");

  const access = await assertProviderAccess({
    providerId: draft.providerId,
    userId: user.id,
    targetType: "RentalListingDraft",
    targetId: draft.id,
    action: "draft.discard",
    ip: clientIp(req),
  });
  if (access.role === "STAFF" && draft.createdByUserId !== user.id) {
    throw fail(403, "forbidden", "仅可废弃自己创建的录房草稿");
  }

  if (draft.status === "PUBLISHED") {
    throw fail(409, "invalid_state", "已上架草稿不可废弃，请在「我的房源」中下架");
  }

  await db.$transaction(async (tx) => {
    await tx.rentalListingDraft.update({ where: { id: draft.id }, data: { status: "DISCARDED" } });
    await cancelJobs(tx, { types: ["rental.extract_listing_draft"], payloadKey: "draftId", value: draft.id });
  });

  return NextResponse.json({ ok: true });
});
