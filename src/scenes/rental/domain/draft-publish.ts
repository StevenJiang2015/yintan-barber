import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/core/db";
import { fail, HttpError } from "@/core/http";
import { writeAuditLog } from "@/core/provider";
import {
  mergeDraftPayload,
  MISSING_FIELD_LABELS,
  type RentalDraftPayload,
} from "./draft-extract";
import {
  PlanLimitError,
  refreshPropertyEmbeddings,
  rentalImportBundleSchema,
  upsertRentalBundleTx,
  type RentalEmbedder,
} from "./import";
import { sanitizeTranscriptForSearch } from "./media";

const DEFAULT_FALLBACK_POSTER = "rental/posters/hj-2b-warm.svg";

export type PublishDraftResult = {
  propertyId: string;
  alreadyPublished: boolean;
};

/**
 * 人工 10 秒确认后正式上架：
 * 1. 事务内 FOR UPDATE 锁草稿行，已 PUBLISHED 直接幂等返回同一 propertyId；
 * 2. 合并前端最后修改的 overrides，校验必填项与小区归属；
 * 3. 复用 upsertRentalBundleTx（内含 Provider 行锁、activeProperties/LAPSED 校验、视频前缀校验与 hasVideo 同步）；
 * 4. 落库草稿 PUBLISHED，事务提交后刷新房源向量并记审计日志。
 */
export async function publishListingDraft(opts: {
  draftId: string;
  providerId: string;
  userId: string;
  memberId?: string;
  overrides?: Partial<RentalDraftPayload>;
  ip?: string | null;
  embedder?: RentalEmbedder;
}): Promise<PublishDraftResult> {
  let result: PublishDraftResult;
  try {
    result = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "RentalListingDraft" WHERE "id" = ${opts.draftId} FOR UPDATE`;
      const draft = await tx.rentalListingDraft.findUnique({
        where: { id: opts.draftId },
        include: { provider: { select: { cityId: true } } },
      });
      if (!draft || draft.providerId !== opts.providerId) {
        throw fail(404, "not_found", "草稿不存在");
      }
      if (draft.provider.cityId && draft.cityId !== draft.provider.cityId) {
        throw fail(400, "bad_city", `草稿城市（${draft.cityId}）与商户所属城市（${draft.provider.cityId}）不一致`);
      }

      if (draft.status === "PUBLISHED" && draft.publishedPropertyId) {
        return { propertyId: draft.publishedPropertyId, alreadyPublished: true };
      }
      if (draft.status !== "READY") {
        throw fail(
          409,
          "invalid_state",
          draft.status === "DISCARDED" ? "该草稿已废弃，无法发布" : "草稿仍在解析中或解析失败，请先核对保存后再上架",
        );
      }

      const cityCommunities = await tx.community.findMany({
        where: { cityId: draft.cityId },
        select: { id: true, districtId: true, coverPosterKey: true },
      });
      const communityMap = new Map(cityCommunities.map((c) => [c.id, c]));

      const payload = opts.overrides
        ? mergeDraftPayload(draft.draftPayload, opts.overrides, new Set(communityMap.keys()))
        : mergeDraftPayload(draft.draftPayload, {}, new Set(communityMap.keys()));

      if (payload.missingFields.length > 0) {
        const names = payload.missingFields.map((f) => MISSING_FIELD_LABELS[f] ?? f).join("、");
        throw fail(400, "validation_failed", `请先补全必填项：${names}`);
      }

      const matchedCommunity = payload.communityId ? communityMap.get(payload.communityId) : undefined;
      const districtId = matchedCommunity?.districtId;
      if (!payload.communityId || !districtId) {
        throw fail(400, "validation_failed", "所属小区无效，请重新选择本城小区");
      }

      const propertyId = `prop_drf_${draft.id}`;
      const coverPosterKey =
        draft.posterKey || draft.extraImageKeys[0] || matchedCommunity?.coverPosterKey || DEFAULT_FALLBACK_POSTER;
      const areaSqm = payload.areaSqm!;
      const saleListWan = payload.saleEnabled ? payload.saleConfig?.listPriceWan : null;
      const rentDailyCents = payload.rentEnabled ? payload.rentConfig?.baseDailyCents : null;

      const media: Array<{
        type: "VIDEO" | "IMAGE";
        roomTag: string;
        storageKey: string;
        posterKey?: string;
        durationSec?: number;
        width?: number;
        height?: number;
        caption?: string;
        aiSummary?: string;
        transcript?: string;
        moderationStatus: "APPROVED";
        sort: number;
      }> = [];

      if (draft.videoKey) {
        const cleanTranscript = sanitizeTranscriptForSearch(draft.transcript);
        media.push({
          type: "VIDEO",
          roomTag: "walkthrough",
          storageKey: draft.videoKey,
          posterKey: coverPosterKey,
          durationSec: draft.videoDurationSec ?? undefined,
          width: draft.videoWidth ?? undefined,
          height: draft.videoHeight ?? undefined,
          caption: payload.mediaCaption ?? payload.title ?? "实拍看房视频",
          aiSummary: payload.mediaAiSummary ?? undefined,
          transcript: cleanTranscript ?? undefined,
          moderationStatus: "APPROVED",
          sort: 0,
        });
      }

      draft.extraImageKeys.forEach((key, idx) => {
        media.push({
          type: "IMAGE",
          roomTag: idx === 0 ? "living_room" : "detail",
          storageKey: key,
          moderationStatus: "APPROVED",
          sort: idx + 1,
        });
      });

      const parsedBundle = rentalImportBundleSchema.safeParse({
        properties: [
          {
            id: propertyId,
            providerId: draft.providerId,
            cityId: draft.cityId,
            districtId,
            communityId: payload.communityId,
            title: payload.title!,
            subtitle: payload.subtitle ?? "",
            layout: payload.layout!,
            bedrooms: payload.bedrooms ?? 2,
            areaSqm,
            floorInfo: payload.floorInfo ?? "",
            hasElevator: payload.hasElevator ?? false,
            orientation: payload.orientation ?? "朝南",
            seaView: payload.seaView ?? false,
            maxGuests: payload.maxGuests ?? 4,
            amenities: payload.amenities ?? [],
            highlights: payload.highlights ?? [],
            description: payload.description || payload.mediaAiSummary || payload.title!,
            coverPosterKey,
            saleEnabled: Boolean(payload.saleEnabled),
            saleConfig:
              payload.saleEnabled && saleListWan
                ? {
                    listPriceWan: Number(saleListWan.toFixed(2)),
                    unitPricePerSqm: Math.round((saleListWan * 10000) / areaSqm),
                    propertyRights: payload.saleConfig?.propertyRights || "70年大产权",
                    taxNote: payload.saleConfig?.taxNote,
                    negotiable: payload.saleConfig?.negotiable ?? true,
                  }
                : undefined,
            rentEnabled: Boolean(payload.rentEnabled),
            rentConfig:
              payload.rentEnabled && rentDailyCents
                ? {
                    baseDailyCents: Math.round(rentDailyCents),
                    minStayDays: payload.rentConfig?.minStayDays ?? 2,
                    depositCents: payload.rentConfig?.depositCents ?? 50000,
                    utilityNote: payload.rentConfig?.utilityNote,
                    seasonalDailyRates: payload.rentConfig?.seasonalDailyRates ?? [],
                    durationDiscounts: payload.rentConfig?.durationDiscounts ?? [
                      { minDays: 7, rate: 0.9, label: "满7天9折" },
                      { minDays: 30, rate: 0.72, label: "月租7.2折" },
                    ],
                  }
                : undefined,
            active: true,
            units: payload.rentEnabled ? [{ unitLabel: "1号房", active: true }] : undefined,
            media,
            replaceMedia: true,
          },
        ],
      });

      if (!parsedBundle.success) {
        throw fail(400, "validation_failed", parsedBundle.error.issues[0]?.message ?? "房源参数校验未通过");
      }

      await upsertRentalBundleTx(tx, parsedBundle.data);

      const creatorMember = await tx.providerMember.findUnique({
        where: {
          providerId_userId: {
            providerId: draft.providerId,
            userId: draft.createdByUserId,
          },
        },
        select: { id: true },
      });
      const ownerMemberId = creatorMember?.id ?? opts.memberId ?? null;
      if (ownerMemberId) {
        await tx.property.update({
          where: { id: propertyId },
          data: { createdByMemberId: ownerMemberId },
        });
      }

      await tx.rentalListingDraft.update({
        where: { id: draft.id },
        data: {
          status: "PUBLISHED",
          draftPayload: payload as unknown as Prisma.InputJsonValue,
          publishedPropertyId: propertyId,
          publishedAt: new Date(),
        },
      });

      return { propertyId, alreadyPublished: false };
    });
  } catch (err) {
    if (err instanceof PlanLimitError) {
      throw fail(409, err.code, err.message);
    }
    if (err instanceof HttpError) throw err;
    throw err;
  }

  if (!result.alreadyPublished) {
    await refreshPropertyEmbeddings([result.propertyId], opts.embedder).catch((err) => {
      console.warn("[rental:draft-publish] embedding refresh failed", err);
    });
    await writeAuditLog({
      providerId: opts.providerId,
      actorId: opts.userId,
      actorRole: "merchant",
      action: "draft.publish",
      targetType: "Property",
      targetId: result.propertyId,
      result: "allow",
      diff: { draftId: opts.draftId },
      ip: opts.ip,
    });
  }

  return result;
}
