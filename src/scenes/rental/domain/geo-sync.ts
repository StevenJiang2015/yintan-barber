import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { db } from "@/core/db";

const CITY_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;

export const geoCitySchema = z.object({
  id: z.string().trim().regex(CITY_ID_RE, "city.id 仅允许小写字母、数字和连字符（1-32 位）"),
  name: z.string().trim().min(1).max(60),
  active: z.boolean().default(true),
});

export const geoDistrictSchema = z.object({
  id: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(60),
  summary: z.string().trim().max(500).default(""),
  tags: z.array(z.string().trim().min(1).max(40)).default([]),
  sort: z.number().int().min(0).max(9999).default(0),
});

export const geoCommunitySchema = z.object({
  id: z.string().trim().min(1).max(64),
  districtId: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(80),
  aliases: z.array(z.string().trim().min(1).max(80)).default([]),
  address: z.string().trim().max(200).default(""),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  hasCentralHeating: z.boolean().default(false),
  beachDistanceM: z.number().int().min(0).max(100000).default(500),
  buildYear: z.number().int().min(1900).max(2100).nullable().optional(),
  elevatorNote: z.string().trim().max(200).default(""),
  coverPosterKey: z.string().trim().min(1).max(512).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(40)).default([]),
});

export const geoFileSchema = z
  .object({
    city: geoCitySchema,
    districts: z.array(geoDistrictSchema).min(1, "至少需要 1 个片区"),
    communities: z.array(geoCommunitySchema).default([]),
  })
  .superRefine((data, ctx) => {
    const districtIds = new Set<string>();
    data.districts.forEach((d, idx) => {
      if (districtIds.has(d.id)) {
        ctx.addIssue({ code: "custom", path: ["districts", idx, "id"], message: `片区 ID 重复: ${d.id}` });
      }
      districtIds.add(d.id);
    });

    const communityIds = new Set<string>();
    data.communities.forEach((c, idx) => {
      if (communityIds.has(c.id)) {
        ctx.addIssue({ code: "custom", path: ["communities", idx, "id"], message: `小区 ID 重复: ${c.id}` });
      }
      communityIds.add(c.id);
      if (!districtIds.has(c.districtId)) {
        ctx.addIssue({
          code: "custom",
          path: ["communities", idx, "districtId"],
          message: `小区 ${c.id} 引用的片区不存在于本文件 districts 中: ${c.districtId}`,
        });
      }
    });
  });

export type GeoBundle = z.infer<typeof geoFileSchema>;

export type SyncGeoResult = {
  cityId: string;
  cityName: string;
  active: boolean;
  districtsUpserted: number;
  communitiesUpserted: number;
  dryRun: boolean;
};

/** 校验并解析单个地理主数据 JSON 对象；传入 expectedCityId 时强校验与文件名一致 */
export function parseGeoBundle(raw: unknown, expectedCityId?: string): GeoBundle {
  const parsed = geoFileSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const where = first?.path.length ? `[${first.path.join(".")}] ` : "";
    throw new Error(`地理主数据校验失败：${where}${first?.message ?? "格式不正确"}`);
  }
  if (expectedCityId && parsed.data.city.id !== expectedCityId) {
    throw new Error(
      `城市 ID 与文件名不一致：文件名期望 "${expectedCityId}"，但 JSON 中 city.id 为 "${parsed.data.city.id}"`,
    );
  }
  return parsed.data;
}

/** 将已校验的 GeoBundle 幂等写入数据库（绝不自动删除旧记录，并拦截跨城 ID 冲突） */
export async function syncGeoBundle(
  bundle: GeoBundle,
  opts: { dryRun?: boolean } = {},
): Promise<SyncGeoResult> {
  const cityId = bundle.city.id;
  const districtIds = bundle.districts.map((d) => d.id);
  const communityIds = bundle.communities.map((c) => c.id);

  // 跨城 ID 冲突检查：禁止误把已有属于其他城市的片区/小区覆盖到当前城市
  const [conflictDistricts, conflictCommunities] = await Promise.all([
    districtIds.length
      ? db.district.findMany({
          where: { id: { in: districtIds }, cityId: { not: cityId } },
          select: { id: true, cityId: true },
        })
      : Promise.resolve([]),
    communityIds.length
      ? db.community.findMany({
          where: { id: { in: communityIds }, cityId: { not: cityId } },
          select: { id: true, cityId: true },
        })
      : Promise.resolve([]),
  ]);

  if (conflictDistricts.length > 0) {
    const detail = conflictDistricts.map((d) => `${d.id}(属于 ${d.cityId})`).join(", ");
    throw new Error(`禁止跨城覆盖片区 ID：${detail}`);
  }
  if (conflictCommunities.length > 0) {
    const detail = conflictCommunities.map((c) => `${c.id}(属于 ${c.cityId})`).join(", ");
    throw new Error(`禁止跨城覆盖小区 ID：${detail}`);
  }

  if (opts.dryRun) {
    return {
      cityId,
      cityName: bundle.city.name,
      active: bundle.city.active,
      districtsUpserted: bundle.districts.length,
      communitiesUpserted: bundle.communities.length,
      dryRun: true,
    };
  }

  await db.$transaction(async (tx) => {
    await tx.city.upsert({
      where: { id: cityId },
      create: { id: cityId, name: bundle.city.name, active: bundle.city.active },
      update: { name: bundle.city.name, active: bundle.city.active },
    });

    for (const d of bundle.districts) {
      const data = {
        cityId,
        name: d.name,
        summary: d.summary,
        tags: d.tags,
        sort: d.sort,
      };
      await tx.district.upsert({
        where: { id: d.id },
        create: { id: d.id, ...data },
        update: data,
      });
    }

    for (const c of bundle.communities) {
      const data = {
        cityId,
        districtId: c.districtId,
        name: c.name,
        aliases: c.aliases,
        address: c.address,
        lat: c.lat,
        lng: c.lng,
        hasCentralHeating: c.hasCentralHeating,
        beachDistanceM: c.beachDistanceM,
        buildYear: c.buildYear ?? null,
        elevatorNote: c.elevatorNote,
        coverPosterKey: c.coverPosterKey ?? null,
        tags: c.tags,
      };
      await tx.community.upsert({
        where: { id: c.id },
        create: { id: c.id, ...data },
        update: data,
      });
    }
  });

  return {
    cityId,
    cityName: bundle.city.name,
    active: bundle.city.active,
    districtsUpserted: bundle.districts.length,
    communitiesUpserted: bundle.communities.length,
    dryRun: false,
  };
}

/** 读取并同步单个 data/geo/<cityId>.json 文件 */
export async function syncGeoFile(
  filePath: string,
  opts: { dryRun?: boolean } = {},
): Promise<SyncGeoResult> {
  const abs = path.resolve(process.cwd(), filePath);
  const ext = path.extname(abs).toLowerCase();
  if (ext !== ".json") {
    throw new Error(`仅支持 .json 文件：${filePath}`);
  }
  const expectedCityId = path.basename(abs, ext);
  const rawText = readFileSync(abs, "utf8");
  const rawJson: unknown = JSON.parse(rawText);
  const bundle = parseGeoBundle(rawJson, expectedCityId);
  return syncGeoBundle(bundle, opts);
}

/** 扫描并按文件名排序同步目录下的全部 *.json 地理主数据文件 */
export async function syncGeoDir(
  dirPath = "data/geo",
  opts: { dryRun?: boolean } = {},
): Promise<SyncGeoResult[]> {
  const absDir = path.resolve(process.cwd(), dirPath);
  if (!statSync(absDir).isDirectory()) {
    throw new Error(`地理主数据目录不存在：${absDir}`);
  }
  const files = readdirSync(absDir)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => path.join(absDir, name));

  const results: SyncGeoResult[] = [];
  for (const file of files) {
    results.push(await syncGeoFile(file, opts));
  }
  return results;
}
