import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { db } from "@/core/db";
import { fail } from "@/core/http";
import { imagePresetUrl } from "@/core/media";
import { assertCapacity, lockEntitlement } from "@/core/plan";
import { writeAuditLog } from "@/core/provider";
import { parseRentConfig, parseSaleConfig } from "./config";

export type MerchantPropertyItem = {
  id: string;
  providerId: string;
  cityId: string;
  communityName: string;
  districtName: string;
  title: string;
  layout: string;
  areaSqm: number;
  active: boolean;
  hasVideo: boolean;
  coverUrl: string;
  saleEnabled: boolean;
  saleListPriceWan: number | null;
  rentEnabled: boolean;
  rentBaseDailyYuan: number | null;
  sharePath: string;
  updatedAt: string;
};

export const quickUpdatePropertySchema = z.object({
  active: z.boolean().optional(),
  title: z.string().trim().min(2, "标题至少 2 字").max(80, "标题不超过 80 字").optional(),
  saleEnabled: z.boolean().optional(),
  saleListPriceWan: z.number().positive("售价需大于 0").max(10000).optional(),
  rentEnabled: z.boolean().optional(),
  rentBaseDailyYuan: z.number().positive("日租需大于 0").max(50000).optional(),
});

export type QuickUpdatePropertyInput = z.infer<typeof quickUpdatePropertySchema>;

export async function listMerchantProperties(
  providerId: string,
  opts: { createdByMemberId?: string } = {},
): Promise<MerchantPropertyItem[]> {
  const rows = await db.property.findMany({
    where: {
      providerId,
      ...(opts.createdByMemberId ? { createdByMemberId: opts.createdByMemberId } : {}),
    },
    orderBy: [{ active: "desc" }, { updatedAt: "desc" }],
    select: {
      id: true,
      providerId: true,
      cityId: true,
      title: true,
      layout: true,
      areaSqm: true,
      active: true,
      hasVideo: true,
      coverPosterKey: true,
      saleEnabled: true,
      saleConfig: true,
      rentEnabled: true,
      rentConfig: true,
      updatedAt: true,
      community: { select: { name: true } },
      district: { select: { name: true } },
    },
  });

  return rows.map((r) => {
    const sale = r.saleEnabled ? parseSaleConfig(r.saleConfig) : null;
    const rent = r.rentEnabled ? parseRentConfig(r.rentConfig) : null;
    return {
      id: r.id,
      providerId: r.providerId,
      cityId: r.cityId,
      communityName: r.community.name,
      districtName: r.district.name,
      title: r.title,
      layout: r.layout,
      areaSqm: r.areaSqm,
      active: r.active,
      hasVideo: r.hasVideo,
      coverUrl: imagePresetUrl(r.coverPosterKey, "thumb", r.title),
      saleEnabled: r.saleEnabled,
      saleListPriceWan: sale?.listPriceWan ?? null,
      rentEnabled: r.rentEnabled,
      rentBaseDailyYuan: rent ? Math.round(rent.baseDailyCents / 100) : null,
      sharePath: `/rental?p=${encodeURIComponent(r.providerId)}&city=${encodeURIComponent(r.cityId)}`,
      updatedAt: r.updatedAt.toISOString(),
    };
  });
}

/**
 * 商户「我的房源」极简更新：支持一键上下架、改标题、改售价与日租底价。
 * 下架 → 重新上架时强制加 Provider 行锁并校验套餐 activeProperties 上限与 LAPSED 状态。
 */
export async function quickUpdateMerchantProperty(opts: {
  propertyId: string;
  providerId: string;
  patch: QuickUpdatePropertyInput;
  actorId: string;
  ip?: string | null;
}): Promise<MerchantPropertyItem> {
  const { updated, beforeSnapshot, afterSnapshot } = await db.$transaction(async (tx) => {
    const existing = await tx.property.findUnique({
      where: { id: opts.propertyId },
      select: {
        id: true,
        providerId: true,
        cityId: true,
        title: true,
        layout: true,
        areaSqm: true,
        active: true,
        hasVideo: true,
        coverPosterKey: true,
        saleEnabled: true,
        saleConfig: true,
        rentEnabled: true,
        rentConfig: true,
        community: { select: { name: true } },
        district: { select: { name: true } },
      },
    });
    if (!existing || existing.providerId !== opts.providerId) {
      throw fail(404, "not_found", "房源不存在");
    }

    const turningOn = opts.patch.active === true && !existing.active;
    if (turningOn) {
      const ent = await lockEntitlement(tx, opts.providerId);
      const currentActive = await tx.property.count({ where: { providerId: opts.providerId, active: true } });
      assertCapacity(ent, "activeProperties", currentActive, 1);
    }

    const nextSaleEnabled = opts.patch.saleEnabled ?? existing.saleEnabled;
    const nextRentEnabled = opts.patch.rentEnabled ?? existing.rentEnabled;
    if (!nextSaleEnabled && !nextRentEnabled) {
      throw fail(400, "bad_request", "买卖与租房至少需保留一项开启");
    }

    const oldSale = parseSaleConfig(existing.saleConfig);
    const oldRent = parseRentConfig(existing.rentConfig);

    let nextSaleConfig: Prisma.InputJsonValue | typeof Prisma.DbNull | undefined;
    if (nextSaleEnabled) {
      const priceWan = opts.patch.saleListPriceWan ?? oldSale?.listPriceWan;
      if (!priceWan || priceWan <= 0) {
        throw fail(400, "bad_request", "开启售卖时请填写挂牌售价（万元）");
      }
      nextSaleConfig = {
        ...(oldSale ?? { propertyRights: "70年大产权", negotiable: true }),
        listPriceWan: Number(priceWan.toFixed(2)),
        unitPricePerSqm:
          existing.areaSqm > 0 ? Math.round((priceWan * 10000) / existing.areaSqm) : oldSale?.unitPricePerSqm,
      } as unknown as Prisma.InputJsonValue;
    } else if (opts.patch.saleEnabled === false) {
      nextSaleConfig = Prisma.DbNull;
    }

    let nextRentConfig: Prisma.InputJsonValue | typeof Prisma.DbNull | undefined;
    if (nextRentEnabled) {
      const baseDailyCents =
        opts.patch.rentBaseDailyYuan !== undefined
          ? Math.round(opts.patch.rentBaseDailyYuan * 100)
          : oldRent?.baseDailyCents;
      if (!baseDailyCents || baseDailyCents <= 0) {
        throw fail(400, "bad_request", "开启出租时请填写基准日租（元/晚）");
      }
      nextRentConfig = {
        ...(oldRent ?? {
          minStayDays: 2,
          depositCents: 50000,
          seasonalDailyRates: [],
          durationDiscounts: [
            { minDays: 7, rate: 0.9, label: "满7天9折" },
            { minDays: 30, rate: 0.72, label: "月租7.2折" },
          ],
        }),
        baseDailyCents,
      } as unknown as Prisma.InputJsonValue;

      // 开启出租且尚无物理套间时自动补建 1 条默认套间，保证档期和下单正常
      const unitCount = await tx.rentalUnit.count({ where: { propertyId: existing.id } });
      if (unitCount === 0) {
        await tx.rentalUnit.create({ data: { propertyId: existing.id, unitLabel: "1号房", active: true } });
      }
    } else if (opts.patch.rentEnabled === false) {
      nextRentConfig = Prisma.DbNull;
    }

    const saved = await tx.property.update({
      where: { id: existing.id },
      data: {
        ...(opts.patch.active !== undefined ? { active: opts.patch.active } : {}),
        ...(opts.patch.title !== undefined ? { title: opts.patch.title.trim() } : {}),
        saleEnabled: nextSaleEnabled,
        ...(nextSaleConfig !== undefined ? { saleConfig: nextSaleConfig } : {}),
        rentEnabled: nextRentEnabled,
        ...(nextRentConfig !== undefined ? { rentConfig: nextRentConfig } : {}),
      },
      select: {
        id: true,
        providerId: true,
        cityId: true,
        title: true,
        layout: true,
        areaSqm: true,
        active: true,
        hasVideo: true,
        coverPosterKey: true,
        saleEnabled: true,
        saleConfig: true,
        rentEnabled: true,
        rentConfig: true,
        updatedAt: true,
        community: { select: { name: true } },
        district: { select: { name: true } },
      },
    });

    return {
      updated: saved,
      beforeSnapshot: {
        active: existing.active,
        title: existing.title,
        saleListPriceWan: oldSale?.listPriceWan ?? null,
        rentBaseDailyYuan: oldRent ? Math.round(oldRent.baseDailyCents / 100) : null,
      },
      afterSnapshot: {
        active: saved.active,
        title: saved.title,
        saleListPriceWan: saved.saleEnabled ? (parseSaleConfig(saved.saleConfig)?.listPriceWan ?? null) : null,
        rentBaseDailyYuan: saved.rentEnabled
          ? Math.round((parseRentConfig(saved.rentConfig)?.baseDailyCents ?? 0) / 100) || null
          : null,
      },
    };
  });

  await writeAuditLog({
    providerId: opts.providerId,
    actorId: opts.actorId,
    actorRole: "merchant",
    action: "property.quick_update",
    targetType: "Property",
    targetId: updated.id,
    result: "allow",
    diff: { before: beforeSnapshot, after: afterSnapshot },
    ip: opts.ip,
  });

  const sale = updated.saleEnabled ? parseSaleConfig(updated.saleConfig) : null;
  const rent = updated.rentEnabled ? parseRentConfig(updated.rentConfig) : null;
  return {
    id: updated.id,
    providerId: updated.providerId,
    cityId: updated.cityId,
    communityName: updated.community.name,
    districtName: updated.district.name,
    title: updated.title,
    layout: updated.layout,
    areaSqm: updated.areaSqm,
    active: updated.active,
    hasVideo: updated.hasVideo,
    coverUrl: imagePresetUrl(updated.coverPosterKey, "thumb", updated.title),
    saleEnabled: updated.saleEnabled,
    saleListPriceWan: sale?.listPriceWan ?? null,
    rentEnabled: updated.rentEnabled,
    rentBaseDailyYuan: rent ? Math.round(rent.baseDailyCents / 100) : null,
    sharePath: `/rental?p=${encodeURIComponent(updated.providerId)}&city=${encodeURIComponent(updated.cityId)}`,
    updatedAt: updated.updatedAt.toISOString(),
  };
}
