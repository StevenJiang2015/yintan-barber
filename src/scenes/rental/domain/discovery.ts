import type { Prisma } from "@/generated/prisma/client";
import type { KnowledgeSourcesCardData } from "@/core/cards";
import { db } from "@/core/db";
import { embedQuery } from "@/core/llm";
import { formatLocationAddress } from "@/core/map";
import { imagePresetUrl } from "@/core/media";
import { chineseBigrams, cosineSimilarity, searchKnowledge, type RagHit } from "@/core/rag";
import { addDays, fmtPrice, todaySh } from "@/core/time";
import type { ToolFacts } from "@/core/agent/tool";
import {
  RENTAL_SCENE_ID,
  type PropertyDetailView,
  type PropertySummary,
  type RentalCommunityOption,
  type RentalComparisonChip,
  type RentalDistrictOption,
  type RentalIntent,
  type RentalListingsResponse,
  type StayQuoteView,
} from "../cards";
import { filterAvailablePropertyIds } from "./availability";
import { addIsoDays, diffIsoDays, parseRentConfig, parseSaleConfig } from "./config";
import { buildPropertyBaseSearchText, buildPropertySearchText, findTranscriptMatchSnippet, toRentalMediaItems } from "./media";
import { calculateStayQuote, currentDailyFromCents, factsFromQuote, formatSalePriceText } from "./pricing";

export const DEFAULT_CITY_ID = "yintan";

export const propertyFullInclude = {
  provider: { select: { id: true, name: true, phone: true, status: true } },
  city: { select: { name: true } },
  district: { select: { id: true, name: true } },
  community: {
    select: {
      id: true,
      name: true,
      aliases: true,
      address: true,
      lat: true,
      lng: true,
      buildYear: true,
      hasCentralHeating: true,
      beachDistanceM: true,
      elevatorNote: true,
      tags: true,
    },
  },
  media: {
    where: { moderationStatus: "APPROVED" as const },
    orderBy: { sort: "asc" as const },
  },
  units: {
    where: { active: true },
    select: { id: true },
  },
} satisfies Prisma.PropertyInclude;

export type PropertyFullRow = Prisma.PropertyGetPayload<{ include: typeof propertyFullInclude }>;

export type DiscoverFilters = {
  cityId: string;
  /** V0 租户闭包隔离：私域态由服务端强制注入，严禁由 LLM 工具入参覆盖 */
  scopeProviderId?: string;
  intent: RentalIntent;
  geoQuery?: string;
  listingQuery?: string;
  bedrooms?: number;
  maxBudgetWan?: number;
  maxDailyCents?: number;
  hasElevator?: boolean;
  hasCentralHeating?: boolean;
  seaView?: boolean;
  hasVideo?: boolean;
  checkIn?: string;
  checkOut?: string;
  stayDays?: number;
  limit?: number;
  /** 跳过付费 Embedding 调用，仅走纯 Bigram 词法检索（用于 0-Token 快捷动作与降级路径） */
  skipEmbed?: boolean;
};

export type DiscoverResult = {
  intent: RentalIntent;
  items: PropertySummary[];
  stayRange?: { checkIn: string; checkOut: string; days: number };
  relaxedReason?: string;
  ragHits: RagHit[];
  ragTopScore: number | null;
  sourcesCard?: KnowledgeSourcesCardData;
  chips: RentalComparisonChip[];
  facts: ToolFacts;
};

/** 构造紧凑对比卡片项（价格一律确定性计算，视频仅下发 WebP 封面 + 时长） */
export function toPropertySummary(
  row: PropertyFullRow,
  opts: {
    todayIso?: string;
    stayRange?: { checkIn: string; checkOut: string };
    matchReason?: string;
  } = {},
): { summary: PropertySummary; facts: ToolFacts } {
  const todayIso = opts.todayIso ?? todaySh();
  const saleCfg = row.saleEnabled ? parseSaleConfig(row.saleConfig) : null;
  const rentCfg = row.rentEnabled ? parseRentConfig(row.rentConfig) : null;

  let rentQuote: StayQuoteView | undefined;
  if (rentCfg && opts.stayRange) {
    try {
      rentQuote = calculateStayQuote(rentCfg, opts.stayRange.checkIn, opts.stayRange.checkOut);
    } catch {
      rentQuote = undefined;
    }
  }

  const mediaItems = toRentalMediaItems(row.media, row.coverPosterKey);
  const primaryVideo = mediaItems.find((m) => m.type === "VIDEO");
  const dailyFrom = rentCfg ? currentDailyFromCents(rentCfg, todayIso) : undefined;

  const summary: PropertySummary = {
    id: row.id,
    providerId: row.provider.id,
    providerName: row.provider.name,
    cityId: row.cityId,
    districtName: row.district.name,
    communityId: row.community.id,
    communityName: row.community.name,
    hasCentralHeating: row.community.hasCentralHeating,
    beachDistanceM: row.community.beachDistanceM,
    title: row.title,
    subtitle: row.subtitle,
    layout: row.layout,
    bedrooms: row.bedrooms,
    areaSqm: row.areaSqm,
    floorInfo: row.floorInfo,
    hasElevator: row.hasElevator,
    orientation: row.orientation,
    seaView: row.seaView,
    maxGuests: row.maxGuests,
    highlights: row.highlights.slice(0, 3),
    coverUrl: imagePresetUrl(row.coverPosterKey, "thumb", row.title),
    hasVideo: row.hasVideo || Boolean(primaryVideo),
    videoDurationSec: row.primaryVideoDurationSec ?? primaryVideo?.durationSec,
    primaryVideo,
    saleEnabled: row.saleEnabled,
    salePriceText: saleCfg ? formatSalePriceText(saleCfg) : undefined,
    saleListPriceWan: saleCfg?.listPriceWan,
    saleUnitPriceText: saleCfg?.unitPricePerSqm ? `${Math.round(saleCfg.unitPricePerSqm)}元/㎡` : undefined,
    rentEnabled: row.rentEnabled,
    rentDailyFromText: dailyFrom ? `${fmtPrice(dailyFrom)}/晚起` : undefined,
    rentQuote,
    matchReason: opts.matchReason,
  };

  const facts = factsFromQuote(rentQuote, saleCfg);
  if (dailyFrom) facts.amountsCents = [...(facts.amountsCents ?? []), dailyFrom];

  return { summary, facts };
}

export function toPropertyDetail(
  row: PropertyFullRow,
  todayIso = todaySh(),
  sameCommunityCount = 1,
): { detail: PropertyDetailView; facts: ToolFacts } {
  const { summary, facts } = toPropertySummary(row, { todayIso });
  const saleCfg = row.saleEnabled ? parseSaleConfig(row.saleConfig) : null;
  const rentCfg = row.rentEnabled ? parseRentConfig(row.rentConfig) : null;
  const media = toRentalMediaItems(row.media, row.coverPosterKey);

  const detail: PropertyDetailView = {
    ...summary,
    coverUrl: imagePresetUrl(row.coverPosterKey, "detail", row.title),
    amenities: row.amenities,
    description: row.description,
    communityTags: row.community.tags,
    elevatorNote: row.community.elevatorNote,
    buildYear: row.community.buildYear ?? null,
    communityAddress: formatLocationAddress({
      cityName: row.city.name,
      districtName: row.district.name,
      communityName: row.community.name,
      address: row.community.address,
    }),
    communityLat: row.community.lat,
    communityLng: row.community.lng,
    sameCommunityCount,
    saleRights: saleCfg?.propertyRights,
    saleTaxNote: saleCfg?.taxNote,
    rentMinStayDays: rentCfg?.minStayDays,
    rentDepositText: rentCfg ? fmtPrice(rentCfg.depositCents) : undefined,
    rentUtilityNote: rentCfg?.utilityNote,
    rentDiscountLabels: rentCfg?.durationDiscounts.map((d) => d.label),
    media,
    unitCount: row.units.length,
  };

  return { detail, facts };
}

function mergeFacts(list: readonly ToolFacts[], ragTopScore?: number | null): ToolFacts {
  const amounts = new Set<number>();
  const discounts = new Set<string>();
  const entities = new Set<string>();
  for (const f of list) {
    for (const a of f.amountsCents ?? []) amounts.add(a);
    for (const d of f.discountLabels ?? []) discounts.add(d);
    for (const e of f.entityNames ?? []) entities.add(e);
  }
  return {
    amountsCents: [...amounts],
    discountLabels: [...discounts],
    entityNames: [...entities],
    ...(typeof ragTopScore === "number" ? { ragTopScore } : {}),
  };
}

function buildComparisonChips(filters: DiscoverFilters): RentalComparisonChip[] {
  const chips: RentalComparisonChip[] = [];
  if (filters.intent === "RENT") {
    chips.push({ label: "切换看买卖房", action: { type: "refine_discover", intent: "SALE" } });
    if (filters.stayDays !== 30) {
      chips.push({ label: "改按 30 天算月租", action: { type: "refine_discover", intent: "RENT", stayDays: 30 } });
    }
    if (filters.stayDays !== 7) {
      chips.push({ label: "改按 7 天算周租", action: { type: "refine_discover", intent: "RENT", stayDays: 7 } });
    }
  } else {
    chips.push({ label: "切换看按天租房", action: { type: "refine_discover", intent: "RENT", stayDays: 30 } });
  }
  if (!filters.hasVideo) {
    chips.push({ label: "只看有实拍视频", action: { type: "refine_discover", intent: filters.intent, hasVideo: true } });
  }
  if (!filters.seaView) {
    chips.push({ label: "只要看海房", action: { type: "refine_discover", intent: filters.intent, seaView: true } });
  }
  return chips.slice(0, 4);
}

/** 根据硬过滤条件查询候选房源（强制绑定 cityId 与私域 providerId） */
async function queryHardFiltered(
  filters: DiscoverFilters,
  opts: {
    ignoreBudget?: boolean;
    ignoreSoftFlags?: boolean;
    checkIn?: string;
    checkOut?: string;
  } = {},
): Promise<PropertyFullRow[]> {
  const where: Prisma.PropertyWhereInput = {
    cityId: filters.cityId,
    active: true,
    provider: { status: "ACTIVE" },
    ...(filters.scopeProviderId ? { providerId: filters.scopeProviderId } : {}),
    ...(filters.intent === "SALE" ? { saleEnabled: true } : { rentEnabled: true }),
    ...(filters.bedrooms ? { bedrooms: filters.bedrooms } : {}),
    ...(!opts.ignoreSoftFlags && filters.hasElevator ? { hasElevator: true } : {}),
    ...(!opts.ignoreSoftFlags && filters.seaView ? { seaView: true } : {}),
    ...(!opts.ignoreSoftFlags && filters.hasCentralHeating ? { community: { hasCentralHeating: true } } : {}),
    ...(filters.hasVideo ? { hasVideo: true } : {}),
  };

  let rows = await db.property.findMany({
    where,
    include: propertyFullInclude,
    orderBy: [{ sort: "asc" }, { createdAt: "desc" }],
  });

  // 预算硬过滤（价格绝不入向量，一律在代码层按确定性配置过滤）
  if (!opts.ignoreBudget) {
    const todayIso = todaySh();
    if (filters.intent === "SALE" && filters.maxBudgetWan) {
      rows = rows.filter((r) => {
        const cfg = parseSaleConfig(r.saleConfig);
        return cfg ? cfg.listPriceWan <= filters.maxBudgetWan! : false;
      });
    } else if (filters.intent === "RENT" && filters.maxDailyCents) {
      rows = rows.filter((r) => {
        const cfg = parseRentConfig(r.rentConfig);
        if (!cfg) return false;
        return currentDailyFromCents(cfg, todayIso) <= filters.maxDailyCents!;
      });
    }
  }

  // 租房真实空档校验
  if (filters.intent === "RENT" && opts.checkIn && opts.checkOut) {
    const freeIds = await filterAvailablePropertyIds(
      rows.map((r) => r.id),
      opts.checkIn,
      opts.checkOut,
    );
    rows = rows.filter((r) => freeIds.has(r.id));
  }

  return rows;
}

/** 房源纯语义重排（复用 core/rag 余弦 + 中文 Bigram 混合打分，融合小区 RAG 命中加权与视频 caption/aiSummary/transcript） */
async function rerankProperties(
  rows: readonly PropertyFullRow[],
  params: {
    queryText: string;
    ragCommunityIds: ReadonlySet<string>;
    ragDistrictIds: ReadonlySet<string>;
    skipEmbed?: boolean;
  },
): Promise<{ row: PropertyFullRow; score: number; reason?: string }[]> {
  if (!rows.length) return [];
  const q = params.queryText.trim();
  const qBigrams = q ? chineseBigrams(q) : [];
  const qVec = q && !params.skipEmbed ? await embedQuery(q).catch(() => [] as number[]) : [];
  const hasVec = qVec.length > 0 && rows.some((r) => r.descriptionEmbedding.length === qVec.length);

  return rows
    .map((row) => {
      const baseTextLower = buildPropertyBaseSearchText(row).toLowerCase();
      const searchText = buildPropertySearchText(row).toLowerCase();
      let lex = 0;
      if (qBigrams.length) {
        let hits = 0;
        for (const gram of qBigrams) {
          if (searchText.includes(gram)) hits += 1;
        }
        lex = Math.min(1, hits / qBigrams.length);
      }
      const vec = hasVec ? cosineSimilarity(qVec, row.descriptionEmbedding) : 0;
      let score = hasVec ? 0.65 * vec + 0.35 * lex : lex;

      const reasons: string[] = [];
      if (params.ragCommunityIds.has(row.communityId)) {
        score += 0.25;
        reasons.push(`匹配推荐小区「${row.community.name}」`);
      } else if (params.ragDistrictIds.has(row.districtId)) {
        score += 0.12;
        reasons.push(`位于推荐片区「${row.district.name}」`);
      }
      if (q) {
        const snippet = findTranscriptMatchSnippet(q, row.media, baseTextLower);
        if (snippet) {
          reasons.push(`视频口播提及「${snippet}」`);
        }
      }
      if (row.hasVideo) {
        score += 0.03;
      }

      return { row, score, reason: reasons.length ? reasons.join(" · ") : undefined };
    })
    .sort((a, b) => b.score - a.score || a.row.sort - b.row.sort);
}

/**
 * 复合微工作流发现引擎（1 次调用串联 4 步）：
 * 1. 共享小区 RAG 混合检索；
 * 2. 商户房源 SQL 硬过滤（含私域隔离、实时空档、预算、hasVideo）；
 * 3. 零结果自动柔性松绑（日期 ±3 天 / 放宽预算 15% / 放宽次级硬条件）；
 * 4. 房源纯描述+视频 caption 混合重排 + 确定性阶梯算价。
 */
export async function discoverProperties(
  filters: DiscoverFilters,
  onStatus?: (msg: string) => void,
): Promise<DiscoverResult> {
  const todayIso = todaySh();
  const limit = Math.min(3, Math.max(1, filters.limit ?? 3));

  // 解析租期区间（若只传了天数如 30 天，默认从明天起算）
  let stayRange: { checkIn: string; checkOut: string; days: number } | undefined;
  if (filters.intent === "RENT") {
    if (filters.checkIn && filters.checkOut) {
      const days = Math.max(1, diffIsoDays(filters.checkIn, filters.checkOut));
      stayRange = { checkIn: filters.checkIn, checkOut: filters.checkOut, days };
    } else if (filters.stayDays) {
      const checkIn = filters.checkIn ?? addDays(todayIso, 1);
      const checkOut = addIsoDays(checkIn, filters.stayDays);
      stayRange = { checkIn, checkOut, days: filters.stayDays };
    }
  }

  // 步骤 1：共享片区/小区 RAG 检索
  let ragHits: RagHit[] = [];
  let ragTopScore: number | null = null;
  const ragCommunityIds = new Set<string>();
  const ragDistrictIds = new Set<string>();

  const combinedQuery = [filters.geoQuery, filters.listingQuery].filter(Boolean).join(" ").trim();
  if (filters.geoQuery?.trim() || combinedQuery) {
    onStatus?.("正在检索城市片区与小区配套资料…");
    const rag = await searchKnowledge(filters.geoQuery?.trim() || combinedQuery, {
      sceneId: "rental",
      cityId: filters.cityId,
      topK: 4,
      skipEmbed: filters.skipEmbed,
    });
    ragTopScore = rag.topScore;
    if (rag.grounded) {
      ragHits = rag.hits;
      for (const h of rag.hits) {
        if (h.communityId) ragCommunityIds.add(h.communityId);
        if (h.districtId) ragDistrictIds.add(h.districtId);
      }
      // 文本提及标准小区名时自动对齐 communityId
      const allCommunities = await db.community.findMany({
        where: { cityId: filters.cityId },
        select: { id: true, name: true, aliases: true },
      });
      const ragBlob = rag.hits.map((h) => `${h.heading} ${h.content}`).join(" ");
      for (const c of allCommunities) {
        if ([c.name, ...c.aliases].some((alias) => ragBlob.includes(alias))) {
          ragCommunityIds.add(c.id);
        }
      }
    }
  }

  // 步骤 2：SQL 硬过滤（强制 V0 租户隔离 + 真实空档）
  onStatus?.(
    filters.intent === "RENT" && stayRange
      ? `正在筛选可住房源并核算 ${stayRange.days} 天阶梯折扣…`
      : "正在按条件筛选在售/可租房源…",
  );

  let relaxedReason: string | undefined;
  let candidates = await queryHardFiltered(filters, {
    checkIn: stayRange?.checkIn,
    checkOut: stayRange?.checkOut,
  });

  // 步骤 3：零结果自动柔性松绑（Graceful Relaxation）
  if (!candidates.length && filters.intent === "RENT" && stayRange) {
    for (const shift of [1, 2, 3, -1, -2, -3]) {
      const shiftedIn = addIsoDays(stayRange.checkIn, shift);
      if (shiftedIn < todayIso) continue;
      const shiftedOut = addIsoDays(shiftedIn, stayRange.days);
      const tryRows = await queryHardFiltered(filters, { checkIn: shiftedIn, checkOut: shiftedOut });
      if (tryRows.length) {
        candidates = tryRows;
        stayRange = { checkIn: shiftedIn, checkOut: shiftedOut, days: stayRange.days };
        relaxedReason = `原目标日期暂无完整空档，已自动为您顺延匹配最近可连住档期（${shiftedIn} 至 ${shiftedOut}）`;
        break;
      }
    }
  }

  if (!candidates.length && (filters.maxBudgetWan || filters.maxDailyCents)) {
    const relaxedFilters: DiscoverFilters = {
      ...filters,
      maxBudgetWan: filters.maxBudgetWan ? Number((filters.maxBudgetWan * 1.15).toFixed(1)) : undefined,
      maxDailyCents: filters.maxDailyCents ? Math.round(filters.maxDailyCents * 1.15) : undefined,
    };
    const tryRows = await queryHardFiltered(relaxedFilters, {
      checkIn: stayRange?.checkIn,
      checkOut: stayRange?.checkOut,
    });
    if (tryRows.length) {
      candidates = tryRows;
      relaxedReason = "严格预算内暂无房源，已自动放宽预算约 15% 为您推荐最接近备选";
    }
  }

  if (!candidates.length && (filters.hasElevator || filters.seaView || filters.hasCentralHeating)) {
    const tryRows = await queryHardFiltered(filters, {
      ignoreSoftFlags: true,
      checkIn: stayRange?.checkIn,
      checkOut: stayRange?.checkOut,
    });
    if (tryRows.length) {
      candidates = tryRows;
      relaxedReason = "同时满足全部硬条件的房源暂空，已保留核心户型为您放宽部分次级条件推荐";
    }
  }

  if (!candidates.length) {
    const tryRows = await queryHardFiltered(
      { ...filters, bedrooms: undefined, hasVideo: undefined },
      { ignoreBudget: true, ignoreSoftFlags: true },
    );
    if (tryRows.length) {
      candidates = tryRows;
      relaxedReason = "严格筛选暂无匹配，为您展示当前最热门的可选房源供参考";
    }
  }

  // 步骤 4：房源语义重排 + 确定性算价 + 汇总 V5a 事实账本
  const ranked = await rerankProperties(candidates, {
    queryText: combinedQuery,
    ragCommunityIds,
    ragDistrictIds,
    skipEmbed: filters.skipEmbed,
  });

  const picked = ranked.slice(0, limit);
  const summaries: PropertySummary[] = [];
  const factsList: ToolFacts[] = [];

  for (const item of picked) {
    const { summary, facts } = toPropertySummary(item.row, {
      todayIso,
      stayRange: stayRange ? { checkIn: stayRange.checkIn, checkOut: stayRange.checkOut } : undefined,
      matchReason: item.reason,
    });
    summaries.push(summary);
    factsList.push(facts);
  }

  const sourcesCard: KnowledgeSourcesCardData | undefined = ragHits.length
    ? {
        type: "knowledge_sources",
        query: filters.geoQuery || combinedQuery,
        sources: ragHits.map((h) => ({
          title: h.title,
          heading: h.heading || undefined,
          excerpt: h.content,
          score: h.score,
        })),
      }
    : undefined;

  return {
    intent: filters.intent,
    items: summaries,
    stayRange,
    relaxedReason,
    ragHits,
    ragTopScore,
    sourcesCard,
    chips: buildComparisonChips(filters),
    facts: mergeFacts(factsList, ragTopScore),
  };
}

/** 定向深度对比 2–3 套指定房源（强制执行 V0 私域租户隔离） */
export async function comparePropertiesByIds(params: {
  propertyIds: readonly string[];
  cityId: string;
  scopeProviderId?: string;
  intent: RentalIntent;
  checkIn?: string;
  checkOut?: string;
  stayDays?: number;
}): Promise<{
  items: PropertySummary[];
  stayRange?: { checkIn: string; checkOut: string; days: number };
  facts: ToolFacts;
}> {
  const todayIso = todaySh();
  let stayRange: { checkIn: string; checkOut: string; days: number } | undefined;
  if (params.intent === "RENT") {
    if (params.checkIn && params.checkOut) {
      const days = Math.max(1, diffIsoDays(params.checkIn, params.checkOut));
      stayRange = { checkIn: params.checkIn, checkOut: params.checkOut, days };
    } else if (params.stayDays) {
      const checkIn = params.checkIn ?? addDays(todayIso, 1);
      stayRange = { checkIn, checkOut: addIsoDays(checkIn, params.stayDays), days: params.stayDays };
    }
  }

  const rows = await db.property.findMany({
    where: {
      id: { in: [...params.propertyIds] },
      cityId: params.cityId,
      active: true,
      ...(params.scopeProviderId ? { providerId: params.scopeProviderId } : {}),
    },
    include: propertyFullInclude,
  });

  const orderMap = new Map(params.propertyIds.map((id, i) => [id, i]));
  rows.sort((a, b) => (orderMap.get(a.id) ?? 99) - (orderMap.get(b.id) ?? 99));

  const items: PropertySummary[] = [];
  const factsList: ToolFacts[] = [];
  for (const r of rows) {
    const { summary, facts } = toPropertySummary(r, {
      todayIso,
      stayRange: stayRange ? { checkIn: stayRange.checkIn, checkOut: stayRange.checkOut } : undefined,
    });
    items.push(summary);
    factsList.push(facts);
  }

  return { items, stayRange, facts: mergeFacts(factsList) };
}

/** 读取单套房源完整详情（强制执行 V0 私域租户隔离） */
export async function getPropertyDetailById(params: {
  propertyId: string;
  cityId: string;
  scopeProviderId?: string;
}): Promise<{ row: PropertyFullRow; detail: PropertyDetailView; facts: ToolFacts } | null> {
  const row = await db.property.findFirst({
    where: {
      id: params.propertyId,
      cityId: params.cityId,
      active: true,
      ...(params.scopeProviderId ? { providerId: params.scopeProviderId } : {}),
    },
    include: propertyFullInclude,
  });
  if (!row) return null;
  const sameCommunityCount = await db.property.count({
    where: {
      cityId: params.cityId,
      communityId: row.communityId,
      active: true,
      provider: { status: "ACTIVE" },
      ...(params.scopeProviderId ? { providerId: params.scopeProviderId } : {}),
    },
  });
  const { detail, facts } = toPropertyDetail(row, todaySh(), sameCommunityCount);
  return { row, detail, facts };
}

/** 确定性房源库筛选（供 /rental/listings 0-Token 浏览与勾选对比，强绑 cityId 与私域 providerId） */
export async function queryRentalListings(params: {
  cityId: string;
  scopeProviderId?: string;
  intent?: "SALE" | "RENT" | "ALL";
  districtId?: string;
  communityId?: string;
  hasVideo?: boolean;
  stayDays?: number;
}): Promise<RentalListingsResponse> {
  const todayIso = todaySh();
  const intent = params.intent ?? "ALL";
  const stayDays =
    intent !== "SALE" && params.stayDays && Number.isFinite(params.stayDays)
      ? Math.min(180, Math.max(2, Math.round(params.stayDays)))
      : undefined;
  const stayRange = stayDays
    ? (() => {
        const checkIn = addDays(todayIso, 1);
        return { checkIn, checkOut: addIsoDays(checkIn, stayDays) };
      })()
    : undefined;

  const baseWhere: Prisma.PropertyWhereInput = {
    cityId: params.cityId,
    active: true,
    provider: { status: "ACTIVE" },
    ...(params.scopeProviderId ? { providerId: params.scopeProviderId } : {}),
    ...(intent === "SALE" ? { saleEnabled: true } : intent === "RENT" ? { rentEnabled: true } : {}),
  };

  const [cityRow, providerRow, districts, scopedCommunityRows, rows] = await Promise.all([
    db.city.findUnique({ where: { id: params.cityId }, select: { id: true, name: true } }),
    params.scopeProviderId
      ? db.provider.findFirst({
          where: { id: params.scopeProviderId, sceneId: RENTAL_SCENE_ID, status: "ACTIVE" },
          select: { id: true, name: true },
        })
      : Promise.resolve(null),
    db.district.findMany({
      where: { cityId: params.cityId },
      orderBy: { sort: "asc" },
      select: { id: true, name: true },
    }),
    db.property.findMany({
      where: baseWhere,
      select: {
        districtId: true,
        community: { select: { id: true, name: true } },
      },
    }),
    db.property.findMany({
      where: {
        ...baseWhere,
        ...(params.districtId ? { districtId: params.districtId } : {}),
        ...(params.communityId ? { communityId: params.communityId } : {}),
        ...(params.hasVideo ? { hasVideo: true } : {}),
      },
      include: propertyFullInclude,
      orderBy: [{ sort: "asc" }, { createdAt: "desc" }],
    }),
  ]);

  const commMap = new Map<string, RentalCommunityOption>();
  for (const r of scopedCommunityRows) {
    const existing = commMap.get(r.community.id);
    if (existing) {
      existing.count += 1;
    } else {
      commMap.set(r.community.id, {
        id: r.community.id,
        name: r.community.name,
        districtId: r.districtId,
        count: 1,
      });
    }
  }
  const communities = [...commMap.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "zh-CN"));

  const items = rows.map((r) => toPropertySummary(r, { todayIso, stayRange }).summary);
  const districtOptions: RentalDistrictOption[] = districts;

  return {
    city: cityRow ?? { id: params.cityId, name: params.cityId },
    scopeProvider: providerRow ?? null,
    districts: districtOptions,
    communities,
    items,
    total: items.length,
  };
}
