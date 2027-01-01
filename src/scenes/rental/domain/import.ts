import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { db } from "@/core/db";
import { env } from "@/core/env";
import { embedTexts, isLlmEnabled } from "@/core/llm";
import { evaluateCapacity, lockEntitlement, type Entitlement } from "@/core/plan";
import { RENTAL_SCENE_ID } from "../cards";
import { rentConfigSchema, saleConfigSchema } from "./config";
import { DEFAULT_CITY_ID } from "./discovery";
import { buildPropertySearchText } from "./media";

export const rentalImportUnitSchema = z.object({
  id: z.string().min(1).max(64).optional(),
  unitLabel: z.string().trim().min(1).max(40),
  active: z.boolean().default(true),
});

export const rentalImportMediaSchema = z.object({
  id: z.string().min(1).max(64).optional(),
  type: z.enum(["IMAGE", "VIDEO"]),
  roomTag: z.string().trim().min(1).max(32).default("living"),
  storageKey: z.string().trim().min(1).max(255),
  posterKey: z.string().trim().min(1).max(255).nullable().optional(),
  hlsUrl: z.string().trim().url().max(512).nullable().optional(),
  durationSec: z.number().int().positive().max(3600).nullable().optional(),
  width: z.number().int().positive().max(10000).nullable().optional(),
  height: z.number().int().positive().max(10000).nullable().optional(),
  caption: z.string().trim().max(300).nullable().optional(),
  aiSummary: z.string().trim().max(600).nullable().optional(),
  transcript: z.string().trim().max(2000).nullable().optional(),
  moderationStatus: z.enum(["PENDING", "APPROVED", "REJECTED"]).default("APPROVED"),
  sort: z.number().int().min(0).max(9999).default(0),
});

export const rentalImportPropertySchema = z
  .object({
    id: z.string().trim().min(1).max(64),
    providerId: z.string().trim().min(1).max(64),
    cityId: z.string().trim().min(1).max(32).default(DEFAULT_CITY_ID),
    districtId: z.string().trim().min(1).max(64),
    communityId: z.string().trim().min(1).max(64),
    title: z.string().trim().min(2).max(120),
    subtitle: z.string().trim().max(160).default(""),
    layout: z.string().trim().min(1).max(40),
    bedrooms: z.number().int().min(1).max(12).default(2),
    areaSqm: z.number().positive().max(2000),
    floorInfo: z.string().trim().max(40).default(""),
    hasElevator: z.boolean().default(false),
    orientation: z.string().trim().max(24).default("朝南"),
    seaView: z.boolean().default(false),
    maxGuests: z.number().int().min(1).max(20).default(4),
    amenities: z.array(z.string().trim().min(1).max(40)).default([]),
    highlights: z.array(z.string().trim().min(1).max(40)).default([]),
    description: z.string().trim().min(2).max(2000),
    coverPosterKey: z.string().trim().min(1).max(255),
    saleEnabled: z.boolean().default(false),
    saleConfig: saleConfigSchema.nullable().optional(),
    rentEnabled: z.boolean().default(false),
    rentConfig: rentConfigSchema.nullable().optional(),
    active: z.boolean().default(true),
    sort: z.number().int().min(0).max(9999).default(0),
    replaceMedia: z.boolean().default(false),
    units: z.array(rentalImportUnitSchema).optional(),
    media: z.array(rentalImportMediaSchema).optional(),
  })
  .superRefine((val, ctx) => {
    if (!val.saleEnabled && !val.rentEnabled) {
      ctx.addIssue({ code: "custom", path: ["saleEnabled"], message: "saleEnabled 与 rentEnabled 至少需开启一项" });
    }
    if (val.saleEnabled && !val.saleConfig) {
      ctx.addIssue({ code: "custom", path: ["saleConfig"], message: "开启买卖挂牌时必须提供 saleConfig" });
    }
    if (val.rentEnabled && !val.rentConfig) {
      ctx.addIssue({ code: "custom", path: ["rentConfig"], message: "开启按天租房时必须提供 rentConfig" });
    }
  });

export const rentalImportBundleSchema = z.object({
  properties: z.array(rentalImportPropertySchema).min(1).max(200),
});

export type RentalImportBundle = z.infer<typeof rentalImportBundleSchema>;
export type RentalEmbedder = (texts: readonly string[]) => Promise<number[][]>;

export type RentalImportResult = {
  imported: number;
  propertyIds: string[];
  unitsUpserted: number;
  mediaUpserted: number;
  embeddingsUpdated: number;
  embeddingsSkipped: number;
};

type Tx = Prisma.TransactionClient | typeof db;

/** 导入导致在架房源超出套餐额度（或套餐已过期）时抛出，整批事务回滚 */
export class PlanLimitError extends Error {
  constructor(
    readonly providerId: string,
    readonly code: "plan_lapsed" | "plan_limit",
    message: string,
  ) {
    super(`商户 ${providerId}：${message}`);
    this.name = "PlanLimitError";
  }
}

/** 生产环境视频只接受本商户私有前缀的 OSS key 的前缀 */
export function providerVideoPrefix(providerId: string): string {
  return `providers/${providerId}/videos/`;
}

/** 商户图片与视频封面的 OSS key 前缀（对应公开读或 Bucket Policy 放行目录） */
export function providerPosterPrefix(providerId: string): string {
  return `providers/${providerId}/posters/`;
}

/**
 * 视频入口收敛：非 DEMO_MODE 下 VIDEO 的 storageKey 必须为 `providers/{providerId}/videos/` 前缀的 OSS key，
 * 且不允许 hlsUrl 外链（外链会绕过 CDN 签名与按商户计量）。
 */
export function assertVideoStorageKeys(
  providerId: string,
  media: ReadonlyArray<{ type: "IMAGE" | "VIDEO"; storageKey: string; hlsUrl?: string | null }>,
  demo = env().demo,
): void {
  if (demo) return;
  const prefix = providerVideoPrefix(providerId);
  for (const m of media) {
    if (m.type !== "VIDEO") continue;
    if (m.hlsUrl) throw new Error(`视频不支持外链 hlsUrl（会绕过流量计量）：${m.hlsUrl}`);
    if (!m.storageKey.startsWith(prefix) || m.storageKey.includes("..")) {
      throw new Error(`视频 storageKey 必须以 ${prefix} 开头（当前：${m.storageKey}）`);
    }
  }
}

/** 事务内同步房源 hasVideo 与 primaryVideoDurationSec（仅统计 APPROVED 的首条视频） */
export async function refreshPropertyMediaFlags(tx: Tx, propertyId: string): Promise<{
  hasVideo: boolean;
  primaryVideoDurationSec: number | null;
}> {
  const firstVideo = await tx.propertyMedia.findFirst({
    where: { propertyId, type: "VIDEO", moderationStatus: "APPROVED" },
    orderBy: [{ sort: "asc" }, { createdAt: "asc" }],
    select: { durationSec: true },
  });
  const hasVideo = Boolean(firstVideo);
  const primaryVideoDurationSec = firstVideo?.durationSec ?? null;
  await tx.property.update({
    where: { id: propertyId },
    data: { hasVideo, primaryVideoDurationSec },
  });
  return { hasVideo, primaryVideoDurationSec };
}

/** 批量重算房源纯语义向量（融合描述 + 小区名 + 视频 caption/aiSummary，绝不含价格与空档） */
export async function refreshPropertyEmbeddings(
  propertyIds: readonly string[],
  embedder?: RentalEmbedder,
): Promise<{ updated: number; skipped: number }> {
  const uniqueIds = [...new Set(propertyIds)];
  if (!uniqueIds.length) return { updated: 0, skipped: 0 };

  if (!embedder && !isLlmEnabled()) {
    return { updated: 0, skipped: uniqueIds.length };
  }

  const rows = await db.property.findMany({
    where: { id: { in: uniqueIds } },
    include: {
      district: { select: { name: true } },
      community: { select: { name: true, aliases: true, hasCentralHeating: true, tags: true } },
      media: {
        where: { moderationStatus: "APPROVED" },
        orderBy: { sort: "asc" },
        select: { caption: true, aiSummary: true, transcript: true },
      },
    },
  });
  if (!rows.length) return { updated: 0, skipped: 0 };

  const texts = rows.map((r) => buildPropertySearchText(r));
  const vectors = await (embedder ?? embedTexts)(texts);

  let updated = 0;
  let skipped = 0;
  for (let i = 0; i < rows.length; i++) {
    const vec = vectors[i];
    if (Array.isArray(vec) && vec.length > 0) {
      await db.property.update({
        where: { id: rows[i].id },
        data: { descriptionEmbedding: vec },
      });
      updated += 1;
    } else {
      skipped += 1;
    }
  }
  return { updated, skipped };
}

/**
 * 内部批量录入/更新房源、物理套间与多图/视频资产：
 * - Zod 强校验；
 * - 校验 Provider / City / District / Community 存在性，禁止覆盖其他商户名下既有房源；
 * - 事务内幂等 upsert 并自动同步 hasVideo / primaryVideoDurationSec；
 * - 事务后自动刷新 descriptionEmbedding（mock 模式平滑跳过）。
 */
/** 事务内幂等 upsert 房源包（含 Provider 行锁与在架房源额度校验），供批量导入与草稿发布共用 */
export async function upsertRentalBundleTx(
  tx: Prisma.TransactionClient,
  bundle: RentalImportBundle,
): Promise<{ propertyIds: string[]; unitsUpserted: number; mediaUpserted: number }> {
  const propertyIds: string[] = [];
  let unitsUpserted = 0;
  let mediaUpserted = 0;

  // 套餐在架房源额度：按 providerId 排序加行锁（避免死锁），记录导入前在架数，导入后只拦「净新增」
  const capacity = new Map<string, { ent: Entitlement; before: number }>();
  for (const providerId of [...new Set(bundle.properties.map((p) => p.providerId))].sort()) {
    const exists = await tx.provider.findUnique({ where: { id: providerId }, select: { id: true } });
    if (!exists) continue; // 不存在的商户由下方逐条校验给出明确错误
    const ent = await lockEntitlement(tx, providerId);
    const before = await tx.property.count({ where: { providerId, active: true } });
    capacity.set(providerId, { ent, before });
  }

  for (const prop of bundle.properties) {
      assertVideoStorageKeys(prop.providerId, prop.media ?? []);
      const provider = await tx.provider.findUnique({ where: { id: prop.providerId }, select: { id: true, sceneId: true, cityId: true } });
      const city = await tx.city.findUnique({ where: { id: prop.cityId }, select: { id: true } });
      const district = await tx.district.findUnique({ where: { id: prop.districtId }, select: { id: true, cityId: true } });
      const community = await tx.community.findUnique({ where: { id: prop.communityId }, select: { id: true, districtId: true, cityId: true } });
      const existing = await tx.property.findUnique({ where: { id: prop.id }, select: { id: true, providerId: true } });

      if (!provider || provider.sceneId !== RENTAL_SCENE_ID) {
        throw new Error(`房源 ${prop.id} 的商户不存在或非房产场景: ${prop.providerId}`);
      }
      if (provider.cityId && provider.cityId !== prop.cityId) {
        throw new Error(`房源 ${prop.id} 的城市（${prop.cityId}）与商户所属城市（${provider.cityId}）不一致`);
      }
      if (!city) throw new Error(`房源 ${prop.id} 的城市不存在: ${prop.cityId}`);
      if (!district || district.cityId !== prop.cityId) {
        throw new Error(`房源 ${prop.id} 的片区不存在或不属于城市 ${prop.cityId}: ${prop.districtId}`);
      }
      if (!community || community.cityId !== prop.cityId) {
        throw new Error(`房源 ${prop.id} 的小区不存在或不属于城市 ${prop.cityId}: ${prop.communityId}`);
      }
      if (community.districtId !== prop.districtId) {
        throw new Error(
          `房源 ${prop.id} 的小区 ${prop.communityId} 归属片区 ${community.districtId}，与传入片区 ${prop.districtId} 不一致`,
        );
      }
      if (existing && existing.providerId !== prop.providerId) {
        throw new Error(`房源 ${prop.id} 已归属其他商户（${existing.providerId}），禁止跨商户覆盖`);
      }

      const data = {
        providerId: prop.providerId,
        cityId: prop.cityId,
        districtId: prop.districtId,
        communityId: prop.communityId,
        title: prop.title,
        subtitle: prop.subtitle,
        layout: prop.layout,
        bedrooms: prop.bedrooms,
        areaSqm: prop.areaSqm,
        floorInfo: prop.floorInfo,
        hasElevator: prop.hasElevator,
        orientation: prop.orientation,
        seaView: prop.seaView,
        maxGuests: prop.maxGuests,
        amenities: prop.amenities,
        highlights: prop.highlights,
        description: prop.description,
        coverPosterKey: prop.coverPosterKey,
        saleEnabled: prop.saleEnabled,
        saleConfig: prop.saleEnabled && prop.saleConfig ? (prop.saleConfig as unknown as Prisma.InputJsonValue) : undefined,
        rentEnabled: prop.rentEnabled,
        rentConfig: prop.rentEnabled && prop.rentConfig ? (prop.rentConfig as unknown as Prisma.InputJsonValue) : undefined,
        active: prop.active,
        sort: prop.sort,
      };

      await tx.property.upsert({
        where: { id: prop.id },
        create: { id: prop.id, ...data },
        update: {
          ...data,
          ...(!prop.saleEnabled ? { saleConfig: Prisma.DbNull } : {}),
          ...(!prop.rentEnabled ? { rentConfig: Prisma.DbNull } : {}),
        },
      });
      propertyIds.push(prop.id);

      // 物理套间 upsert
      if (prop.units && prop.units.length > 0) {
        for (const u of prop.units) {
          if (u.id) {
            const oldUnit = await tx.rentalUnit.findUnique({ where: { id: u.id }, select: { propertyId: true } });
            if (oldUnit && oldUnit.propertyId !== prop.id) {
              throw new Error(`套间 ${u.id} 已归属其他房源（${oldUnit.propertyId}）`);
            }
            await tx.rentalUnit.upsert({
              where: { id: u.id },
              create: { id: u.id, propertyId: prop.id, unitLabel: u.unitLabel, active: u.active },
              update: { unitLabel: u.unitLabel, active: u.active },
            });
          } else {
            const found = await tx.rentalUnit.findFirst({
              where: { propertyId: prop.id, unitLabel: u.unitLabel },
              select: { id: true },
            });
            if (found) {
              await tx.rentalUnit.update({ where: { id: found.id }, data: { active: u.active } });
            } else {
              await tx.rentalUnit.create({ data: { propertyId: prop.id, unitLabel: u.unitLabel, active: u.active } });
            }
          }
          unitsUpserted += 1;
        }
      } else if (prop.rentEnabled) {
        const count = await tx.rentalUnit.count({ where: { propertyId: prop.id } });
        if (count === 0) {
          await tx.rentalUnit.create({ data: { propertyId: prop.id, unitLabel: "1号房", active: true } });
          unitsUpserted += 1;
        }
      }

      // 媒体资产 upsert
      if (prop.replaceMedia) {
        await tx.propertyMedia.deleteMany({ where: { propertyId: prop.id } });
      }
      for (const m of prop.media ?? []) {
        const mData = {
          providerId: prop.providerId,
          propertyId: prop.id,
          type: m.type,
          roomTag: m.roomTag,
          storageKey: m.storageKey,
          posterKey: m.posterKey ?? null,
          hlsUrl: m.hlsUrl ?? null,
          durationSec: m.durationSec ?? null,
          width: m.width ?? null,
          height: m.height ?? null,
          caption: m.caption ?? null,
          aiSummary: m.aiSummary ?? null,
          transcript: m.transcript ?? null,
          moderationStatus: m.moderationStatus,
          sort: m.sort,
        };
        if (m.id) {
          const oldMedia = await tx.propertyMedia.findUnique({ where: { id: m.id }, select: { propertyId: true } });
          if (oldMedia && oldMedia.propertyId !== prop.id) {
            throw new Error(`媒体 ${m.id} 已归属其他房源（${oldMedia.propertyId}）`);
          }
          await tx.propertyMedia.upsert({
            where: { id: m.id },
            create: { id: m.id, ...mData },
            update: mData,
          });
        } else {
          const found = await tx.propertyMedia.findFirst({
            where: { propertyId: prop.id, storageKey: m.storageKey },
            select: { id: true },
          });
          if (found) {
            await tx.propertyMedia.update({ where: { id: found.id }, data: mData });
          } else {
            await tx.propertyMedia.create({ data: mData });
          }
        }
        mediaUpserted += 1;
      }

      await refreshPropertyMediaFlags(tx, prop.id);
    }

  for (const [providerId, { ent, before }] of capacity) {
    const after = await tx.property.count({ where: { providerId, active: true } });
    const d = evaluateCapacity(ent, "activeProperties", before, after - before);
    if (!d.ok) throw new PlanLimitError(providerId, d.code, d.message);
  }

  return { propertyIds, unitsUpserted, mediaUpserted };
}

export async function importRentalBundle(
  rawBundle: unknown,
  opts: { embedder?: RentalEmbedder } = {},
): Promise<RentalImportResult> {
  const bundle = rentalImportBundleSchema.parse(rawBundle);
  const summary = await db.$transaction((tx) => upsertRentalBundleTx(tx, bundle));

  const emb = await refreshPropertyEmbeddings(summary.propertyIds, opts.embedder);
  return {
    imported: summary.propertyIds.length,
    propertyIds: summary.propertyIds,
    unitsUpserted: summary.unitsUpserted,
    mediaUpserted: summary.mediaUpserted,
    embeddingsUpdated: emb.updated,
    embeddingsSkipped: emb.skipped,
  };
}
