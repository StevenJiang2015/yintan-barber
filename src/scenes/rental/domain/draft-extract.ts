import type { Prisma, RentalDraftExtractionMode } from "@/generated/prisma/client";
import { postWecom } from "@/core/adapters/notifier";
import { db } from "@/core/db";
import { env } from "@/core/env";
import {
  describeVideoFrames,
  estimateCostMicroCny,
  getLlmClient,
  isLlmEnabled,
  resolveModel,
  transcribeAudioUrl,
  type AsrResult,
  type VlmResult,
} from "@/core/llm";
import { signOssGetUrl } from "@/core/media";

export type RentalDraftSaleConfig = {
  listPriceWan?: number | null;
  propertyRights?: string;
  taxNote?: string;
  negotiable?: boolean;
};

export type RentalDraftRentConfig = {
  baseDailyCents?: number | null;
  minStayDays?: number;
  depositCents?: number;
  utilityNote?: string;
  seasonalDailyRates?: Array<{ name: string; months: number[]; dailyCents: number }>;
  durationDiscounts?: Array<{ minDays: number; rate: number; label: string }>;
};

export type RentalDraftPayload = {
  communityId?: string | null;
  communityMention?: string | null;
  title?: string | null;
  subtitle?: string | null;
  layout?: string | null;
  bedrooms?: number | null;
  areaSqm?: number | null;
  floorInfo?: string | null;
  hasElevator?: boolean | null;
  orientation?: string | null;
  seaView?: boolean | null;
  maxGuests?: number | null;
  amenities?: string[];
  highlights?: string[];
  description?: string | null;
  saleEnabled?: boolean;
  saleConfig?: RentalDraftSaleConfig | null;
  rentEnabled?: boolean;
  rentConfig?: RentalDraftRentConfig | null;
  mediaCaption?: string | null;
  mediaAiSummary?: string | null;
  missingFields: string[];
  uncertainFields: string[];
  priceQuotes: string[];
};

export { MISSING_FIELD_LABELS } from "../cards";

/** 确定性计算草稿发布前缺失的必填项（不依赖模型自报） */
export function computeMissingFields(payload: Partial<RentalDraftPayload>): string[] {
  const missing: string[] = [];
  if (!payload.communityId?.trim()) missing.push("communityId");
  if (!payload.title?.trim() || payload.title.trim().length < 2) missing.push("title");
  if (!payload.layout?.trim() || payload.layout.trim().length < 2) missing.push("layout");
  if (typeof payload.areaSqm !== "number" || !Number.isFinite(payload.areaSqm) || payload.areaSqm <= 0) {
    missing.push("areaSqm");
  }
  const saleOn = Boolean(payload.saleEnabled);
  const rentOn = Boolean(payload.rentEnabled);
  if (!saleOn && !rentOn) {
    missing.push("saleOrRent");
  }
  if (saleOn) {
    const p = payload.saleConfig?.listPriceWan;
    if (typeof p !== "number" || !Number.isFinite(p) || p <= 0) missing.push("saleConfig.listPriceWan");
  }
  if (rentOn) {
    const c = payload.rentConfig?.baseDailyCents;
    if (typeof c !== "number" || !Number.isFinite(c) || c <= 0) missing.push("rentConfig.baseDailyCents");
  }
  return missing;
}

function asStr(v: unknown, maxLen: number): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  return s ? s.slice(0, maxLen) : null;
}

function asNum(v: unknown, min: number, max: number): number | null {
  if (typeof v !== "number" || !Number.isFinite(v)) return null;
  return v >= min && v <= max ? v : null;
}

function asBool(v: unknown): boolean | null {
  return typeof v === "boolean" ? v : null;
}

function asStrArray(v: unknown, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(v)) return [];
  return v
    .map((x) => (typeof x === "string" ? x.trim().slice(0, maxLen) : ""))
    .filter(Boolean)
    .slice(0, maxItems);
}

/** 容错清洗任意 JSON / 局部修改为合法 RentalDraftPayload，并确定性重算 missingFields */
export function sanitizeDraftPayload(
  raw: unknown,
  validCommunityIds?: ReadonlySet<string>,
): RentalDraftPayload {
  const o = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const rawCommunityId = asStr(o.communityId, 64);
  const communityId =
    rawCommunityId && (!validCommunityIds || validCommunityIds.has(rawCommunityId)) ? rawCommunityId : null;

  const saleRaw =
    o.saleConfig && typeof o.saleConfig === "object" && !Array.isArray(o.saleConfig)
      ? (o.saleConfig as Record<string, unknown>)
      : null;
  const rentRaw =
    o.rentConfig && typeof o.rentConfig === "object" && !Array.isArray(o.rentConfig)
      ? (o.rentConfig as Record<string, unknown>)
      : null;

  const listPriceWan = saleRaw ? asNum(saleRaw.listPriceWan, 0.1, 10000) : null;
  const baseDailyCents = rentRaw ? asNum(rentRaw.baseDailyCents, 100, 5_000_000) : null;

  const saleEnabled = typeof o.saleEnabled === "boolean" ? o.saleEnabled : listPriceWan !== null;
  const rentEnabled = typeof o.rentEnabled === "boolean" ? o.rentEnabled : baseDailyCents !== null;

  const bedrooms = asNum(o.bedrooms, 1, 6);
  const payload: RentalDraftPayload = {
    communityId,
    communityMention: asStr(o.communityMention, 60),
    title: asStr(o.title, 80),
    subtitle: asStr(o.subtitle, 120),
    layout: asStr(o.layout, 30),
    bedrooms: bedrooms !== null ? Math.round(bedrooms) : null,
    areaSqm: asNum(o.areaSqm, 10, 1000),
    floorInfo: asStr(o.floorInfo, 40),
    hasElevator: asBool(o.hasElevator),
    orientation: asStr(o.orientation, 30),
    seaView: asBool(o.seaView),
    maxGuests: (() => {
      const g = asNum(o.maxGuests, 1, 16);
      return g !== null ? Math.round(g) : null;
    })(),
    amenities: asStrArray(o.amenities, 12, 24),
    highlights: asStrArray(o.highlights, 6, 30),
    description: asStr(o.description, 1000),
    saleEnabled,
    saleConfig: saleEnabled
      ? {
          listPriceWan,
          propertyRights: asStr(saleRaw?.propertyRights, 40) ?? "70年大产权",
          taxNote: asStr(saleRaw?.taxNote, 80) ?? undefined,
          negotiable: typeof saleRaw?.negotiable === "boolean" ? saleRaw.negotiable : true,
        }
      : null,
    rentEnabled,
    rentConfig: rentEnabled
      ? {
          baseDailyCents: baseDailyCents !== null ? Math.round(baseDailyCents) : null,
          minStayDays: (() => {
            const m = asNum(rentRaw?.minStayDays, 1, 90);
            return m !== null ? Math.round(m) : 2;
          })(),
          depositCents: (() => {
            const d = asNum(rentRaw?.depositCents, 0, 5_000_000);
            return d !== null ? Math.round(d) : 50000;
          })(),
          utilityNote: asStr(rentRaw?.utilityNote, 120) ?? undefined,
          seasonalDailyRates: Array.isArray(rentRaw?.seasonalDailyRates)
            ? (rentRaw.seasonalDailyRates as RentalDraftRentConfig["seasonalDailyRates"])
            : undefined,
          durationDiscounts: Array.isArray(rentRaw?.durationDiscounts)
            ? (rentRaw.durationDiscounts as RentalDraftRentConfig["durationDiscounts"])
            : undefined,
        }
      : null,
    mediaCaption: asStr(o.mediaCaption, 200),
    mediaAiSummary: asStr(o.mediaAiSummary, 400),
    missingFields: [],
    uncertainFields: asStrArray(o.uncertainFields, 10, 40),
    priceQuotes: asStrArray(o.priceQuotes, 8, 120),
  };

  payload.missingFields = computeMissingFields(payload);
  return payload;
}

/** 合并旧草稿与前端局部编辑字段，重算 missingFields */
export function mergeDraftPayload(
  base: unknown,
  patch: Partial<RentalDraftPayload>,
  validCommunityIds?: ReadonlySet<string>,
): RentalDraftPayload {
  const cur = sanitizeDraftPayload(base, validCommunityIds);
  const merged: Record<string, unknown> = {
    ...cur,
    ...patch,
    saleConfig:
      patch.saleConfig !== undefined
        ? patch.saleConfig === null
          ? null
          : { ...(cur.saleConfig ?? {}), ...patch.saleConfig }
        : cur.saleConfig,
    rentConfig:
      patch.rentConfig !== undefined
        ? patch.rentConfig === null
          ? null
          : { ...(cur.rentConfig ?? {}), ...patch.rentConfig }
        : cur.rentConfig,
  };
  return sanitizeDraftPayload(merged, validCommunityIds);
}

type CommunityRef = { id: string; name: string; aliases: string[]; districtName: string };

/** 统计去除语气词与标点后的有效文字长度（< 20 字触发无声视频 VLM 兜底） */
export function countMeaningfulChars(text: string): number {
  return text
    .replace(/[\s，。！？、,.;:!?"'“”‘’（）()【】\[\]~～…·\-—嗯啊哦呃那个就是然后呢嘛吧呀哈]+/g, "")
    .trim().length;
}

/** 生成 3–4 张均匀分布的关键帧时间戳（毫秒）供 OSS video/snapshot 截帧 */
export function buildKeyframeOffsetsMs(durationSec?: number | null): number[] {
  if (!durationSec || durationSec <= 4) return [1000, 2000, 3000];
  const ratios = durationSec >= 20 ? [0.15, 0.4, 0.65, 0.85] : [0.2, 0.5, 0.8];
  return [...new Set(ratios.map((r) => Math.max(500, Math.round(durationSec * r * 1000))))];
}

/** 本地 mock / 离线零依赖规则抽取：按小区名/别名与常见口语正则结构化提取 */
export function extractDraftByRules(input: {
  text: string;
  communities: readonly CommunityRef[];
  hasVideo: boolean;
}): RentalDraftPayload {
  const t = input.text.trim();
  const matchedCommunity = input.communities.find((c) =>
    [c.name, ...c.aliases].some((alias) => alias && t.includes(alias)),
  );

  let bedrooms: number | null = null;
  let layout: string | null = null;
  const mLayout = /(\d)\s*[室居]\s*(\d)?\s*厅?(?:\s*(\d)\s*卫)?/.exec(t);
  if (mLayout) {
    bedrooms = Number(mLayout[1]);
    layout = `${mLayout[1]}室${mLayout[2] ?? "1"}厅${mLayout[3] ?? "1"}卫`;
  } else if (/三居|三室/.test(t)) {
    bedrooms = 3;
    layout = "3室2厅1卫";
  } else if (/两居|二居|两室|二室/.test(t)) {
    bedrooms = 2;
    layout = "2室1厅1卫";
  } else if (/一居|一室/.test(t)) {
    bedrooms = 1;
    layout = "1室1厅1卫";
  }

  const mArea = /(\d{2,3}(?:\.\d)?)\s*(?:平|㎡|平米|平方)/.exec(t);
  const areaSqm = mArea ? Number(mArea[1]) : null;

  const mFloor = /((?:高|中|低)楼层|\d{1,2}\s*楼)(?:[/／共]\s*\d{1,2}\s*层)?/.exec(t);
  const floorInfo = mFloor ? mFloor[0].replace(/\s+/g, "") : null;

  const hasElevator = /无电梯|步梯/.test(t) ? false : /电梯|高层/.test(t) ? true : null;
  const seaView = /看海|海景|一线海/.test(t) ? true : null;
  const orientation = /南北通透/.test(t) ? "南北通透" : /朝南|南向/.test(t) ? "朝南" : null;

  const priceQuotes: string[] = [];
  const mSale = /(?:售|卖|总价|急售|挂牌|报价)?\s*(\d{1,4}(?:\.\d{1,2})?)\s*万/.exec(t);
  const listPriceWan = mSale ? Number(mSale[1]) : null;
  if (mSale) priceQuotes.push(mSale[0].trim());

  const mRent = /(?:日租|短租|一天|每晚|每天|租金)?\s*(\d{2,4})\s*(?:元|块)?(?:\/|每)?(?:天|晚|日)/.exec(t);
  const mRentAlt = /(?:日租|短租)\s*(\d{2,4})/.exec(t);
  const rentYuan = mRent ? Number(mRent[1]) : mRentAlt ? Number(mRentAlt[1]) : null;
  if (mRent) priceQuotes.push(mRent[0].trim());
  else if (mRentAlt) priceQuotes.push(mRentAlt[0].trim());

  const saleEnabled = listPriceWan !== null || /出售|卖房|二手房|急售|买房/.test(t);
  const rentEnabled = rentYuan !== null || /短租|日租|月租|旅居|按天|过冬租/.test(t);

  const highlights: string[] = [];
  if (seaView) highlights.push("阳台看海");
  if (/供暖|暖气|过冬/.test(t)) highlights.push("集中供暖");
  if (/精装|拎包/.test(t)) highlights.push("精装拎包入住");
  if (hasElevator) highlights.push("电梯直达");

  const titleParts = [
    matchedCommunity?.name,
    seaView ? "海景" : undefined,
    hasElevator ? "电梯" : undefined,
    bedrooms ? `${bedrooms}居` : undefined,
  ].filter(Boolean);
  const title = titleParts.length >= 2 ? titleParts.join("") : matchedCommunity ? `${matchedCommunity.name}精选好房` : null;

  const summary =
    t.length >= 8
      ? `${matchedCommunity ? `${matchedCommunity.name}` : "银滩"}实拍房源，${
          [layout, orientation, seaView ? "视野看海" : null, hasElevator ? "带电梯" : null]
            .filter(Boolean)
            .join("、") || "户型方正采光良好"
        }，适合度假旅居或常住。`
      : null;

  return sanitizeDraftPayload({
    communityId: matchedCommunity?.id ?? null,
    communityMention: matchedCommunity?.name ?? null,
    title,
    layout,
    bedrooms,
    areaSqm,
    floorInfo,
    hasElevator,
    orientation,
    seaView,
    maxGuests: bedrooms ? Math.min(8, bedrooms * 2) : null,
    highlights,
    description: t ? t.slice(0, 500) : null,
    saleEnabled,
    saleConfig: saleEnabled ? { listPriceWan, propertyRights: "70年大产权", negotiable: true } : null,
    rentEnabled,
    rentConfig: rentEnabled ? { baseDailyCents: rentYuan ? Math.round(rentYuan * 100) : null } : null,
    mediaCaption: input.hasVideo ? (title ?? "实拍看房视频") : null,
    mediaAiSummary: input.hasVideo ? summary : null,
    uncertainFields: [
      ...(areaSqm === null ? ["areaSqm"] : []),
      ...(floorInfo === null ? ["floorInfo"] : []),
    ],
    priceQuotes,
  });
}

const VLM_FRAME_PROMPT = `你是房产实拍视频画面分析助手。请结合这几张同一套房源视频的关键帧：
1. 优先 OCR 抄录画面中出现的花字/字幕（小区名、户型、面积、楼层、价格等，只抄看得清的）；
2. 客观描述可见实景（装修新旧、采光朝向、是否可见海景、家电家具配套、空间格局）；
3. 严禁猜测看不见的价格、面积或产权信息。用 120–260 字简洁中文输出。`;

function buildExtractSystemPrompt(communities: readonly CommunityRef[]): string {
  const list = communities.map((c) => ({
    id: c.id,
    name: c.name,
    district: c.districtName,
    ...(c.aliases.length ? { aliases: c.aliases } : {}),
  }));
  return `你是乳山银滩房产录房信息抽取器。请根据商户提供的文字说明、实拍视频语音转写（ASR）和可选画面描述（VLM），输出严格合法的 JSON 对象（不要输出 Markdown 代码块）。

核心铁律：
1. 信息冲突优先级：merchantNote（商户文字） > transcript（语音转写） > visualNotes（画面描述）。
2. communityId 只能从下方「本城小区主表」中精确选择 id；无法确定时必须填 null，并把听到的原始小区叫法填到 communityMention。
3. 严禁编造任何未提及的价格、面积、楼层或户型；没提到就填 null。
4. 只要原文提到任何售价或租金数字，必须把对应原话原封不动摘录进 priceQuotes 数组。
5. mediaAiSummary 用 120–240 字客观总结采光、朝向、海景、装修、电梯与适合人群（供语义检索用，严禁写入任何价格与日期）。
6. 只返回包含以下字段的 JSON：
{
  "communityId": string | null,
  "communityMention": string | null,
  "title": string | null,
  "subtitle": string | null,
  "layout": string | null,
  "bedrooms": number | null,
  "areaSqm": number | null,
  "floorInfo": string | null,
  "hasElevator": boolean | null,
  "orientation": string | null,
  "seaView": boolean | null,
  "maxGuests": number | null,
  "amenities": string[],
  "highlights": string[],
  "description": string | null,
  "saleEnabled": boolean,
  "saleConfig": { "listPriceWan": number | null, "propertyRights": string, "taxNote": string, "negotiable": boolean } | null,
  "rentEnabled": boolean,
  "rentConfig": { "baseDailyCents": number | null, "minStayDays": number, "depositCents": number, "utilityNote": string } | null,
  "mediaCaption": string | null,
  "mediaAiSummary": string | null,
  "uncertainFields": string[],
  "priceQuotes": string[]
}

本城小区主表：
${JSON.stringify(list)}`;
}

export type ExtractDraftDeps = {
  transcribe?: (fileUrl: string) => Promise<AsrResult>;
  describeFrames?: (frameUrls: readonly string[], prompt: string) => Promise<VlmResult>;
  extractJson?: (systemPrompt: string, userContent: string) => Promise<{ rawJson: unknown; costMicroCny: number }>;
  signVideoGet?: (objectKey: string, process?: string) => string | null;
};

/**
 * 异步执行单条草稿的 AI 抽取管线（供 rental.extract_listing_draft 任务处理器与离线 CLI 共用）：
 * QUEUED/EXTRACTING → (TEXT_ONLY | ASR | ASR_PLUS_NOTE | VLM_FALLBACK) → READY | FAILED
 */
export async function extractListingDraft(
  draftId: string,
  deps: ExtractDraftDeps = {},
): Promise<{ status: "READY" | "FAILED" | "SKIPPED"; extractionMode?: RentalDraftExtractionMode; error?: string }> {
  // CAS 原子领取：若已被废弃或已发布，直接静默退出
  const claimed = await db.rentalListingDraft.updateMany({
    where: { id: draftId, status: { in: ["QUEUED", "EXTRACTING"] } },
    data: { status: "EXTRACTING", errorMessage: null },
  });
  if (claimed.count === 0) return { status: "SKIPPED" };

  const startedAt = Date.now();
  const draft = await db.rentalListingDraft.findUnique({
    where: { id: draftId },
    include: { provider: { select: { name: true, wecomWebhook: true } } },
  });
  if (!draft) return { status: "SKIPPED" };

  try {
    const communityRows = await db.community.findMany({
      where: { cityId: draft.cityId },
      select: { id: true, name: true, aliases: true, district: { select: { name: true } } },
    });
    const communities: CommunityRef[] = communityRows.map((c) => ({
      id: c.id,
      name: c.name,
      aliases: c.aliases,
      districtName: c.district.name,
    }));
    const validCommunityIds = new Set(communities.map((c) => c.id));

    const note = draft.merchantNote?.trim() ?? "";
    const hasVideo = Boolean(draft.videoKey);
    const useRealLlm = Boolean(deps.extractJson) || isLlmEnabled();
    const signGet =
      deps.signVideoGet ?? ((key: string, process?: string) => signOssGetUrl({ objectKey: key, kind: "video", ttlSec: 900, process }));

    let extractionMode: RentalDraftExtractionMode = "TEXT_ONLY";
    let transcript = "";
    let visualNotes = "";
    let costMicroCny = 0;

    if (hasVideo && draft.videoKey) {
      const signedVideo = signGet(draft.videoKey);
      const canRunRemoteMedia = Boolean(signedVideo && (deps.transcribe || isLlmEnabled()));

      if (canRunRemoteMedia && signedVideo) {
        const asrFn = deps.transcribe ?? transcribeAudioUrl;
        const asr = await asrFn(signedVideo);
        transcript = asr.text.trim();
        costMicroCny += asr.costMicroCny;
        const cleanLen = countMeaningfulChars(transcript);

        if (cleanLen < 20) {
          const offsets = buildKeyframeOffsetsMs(asr.durationSec ?? draft.videoDurationSec);
          const frameUrls = offsets
            .map((ms) => signGet(draft.videoKey!, `video/snapshot,t_${ms},f_jpg,w_750,m_fast`))
            .filter((u): u is string => Boolean(u));
          if (frameUrls.length > 0) {
            const vlmFn = deps.describeFrames ?? describeVideoFrames;
            const vlm = await vlmFn(frameUrls, VLM_FRAME_PROMPT);
            visualNotes = vlm.text.trim();
            costMicroCny += vlm.costMicroCny;
          }
          extractionMode = "VLM_FALLBACK";
        } else {
          extractionMode = note ? "ASR_PLUS_NOTE" : "ASR";
        }
      } else {
        // 本地 mock / 未配置 OSS 时平滑走零外部依赖演示分支
        extractionMode = note ? "ASR_PLUS_NOTE" : "VLM_FALLBACK";
        transcript = note
          ? `（本地演示转写）${note}`
          : "（本地演示：未配置 OSS/百炼 Key，跳过云端转写，请在下方核对补全房源信息）";
      }
    } else {
      extractionMode = "TEXT_ONLY";
    }

    let payload: RentalDraftPayload;
    if (useRealLlm && (note || transcript || visualNotes)) {
      const systemPrompt = buildExtractSystemPrompt(communities);
      const userContent = JSON.stringify({
        merchantNote: note || null,
        transcript: transcript || null,
        visualNotes: visualNotes || null,
        hasVideo,
      });

      let rawJson: unknown;
      if (deps.extractJson) {
        const out = await deps.extractJson(systemPrompt, userContent);
        rawJson = out.rawJson;
        costMicroCny += out.costMicroCny;
      } else {
        const model = resolveModel("main");
        const client = getLlmClient();
        const res = await client.chat.completions.create({
          model,
          temperature: 0.1,
          max_tokens: 900,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userContent },
          ],
        });
        const content = res.choices[0]?.message?.content ?? "{}";
        rawJson = JSON.parse(content);
        costMicroCny += estimateCostMicroCny(model, {
          promptTokens: res.usage?.prompt_tokens ?? 0,
          cachedTokens: 0,
          completionTokens: res.usage?.completion_tokens ?? 0,
        });
      }
      payload = sanitizeDraftPayload(rawJson, validCommunityIds);
    } else {
      payload = extractDraftByRules({
        text: [note, transcript, visualNotes].filter(Boolean).join("\n"),
        communities,
        hasVideo,
      });
    }

    const extractMs = Date.now() - startedAt;
    // 防并发废弃覆盖：仅当草稿仍处于 EXTRACTING 时落库为 READY
    const saved = await db.rentalListingDraft.updateMany({
      where: { id: draftId, status: "EXTRACTING" },
      data: {
        status: "READY",
        extractionMode,
        transcript: transcript || null,
        draftPayload: payload as unknown as Prisma.InputJsonValue,
        costMicroCny,
        extractMs,
        errorMessage: null,
      },
    });
    if (saved.count === 0) return { status: "SKIPPED" };

    // 异步轻量通知商户回来 10 秒核对确认（失败不影响草稿状态）
    if (draft.provider.wecomWebhook) {
      const link = `${env().baseUrl}/rental?m=drafts&d=${encodeURIComponent(draftId)}`;
      const missText = payload.missingFields.length
        ? `待补 ${payload.missingFields.length} 项`
        : "字段齐全，可直接确认上架";
      await postWecom(
        draft.provider.wecomWebhook,
        `【AI 录房草稿就绪】${payload.title ?? payload.communityMention ?? "新房源"}（${missText}）\n点击 10 秒核对上架：${link}`,
      ).catch(() => {});
    }

    return { status: "READY", extractionMode };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const safeMsg = rawMsg.includes("404")
      ? "视频文件读取失败，请确认上传完成后重试"
      : rawMsg.includes("超时")
        ? "云端解析超时，请稍后点击重试或直接手动补全"
        : `解析遇到异常：${rawMsg.slice(0, 120)}`;
    await db.rentalListingDraft.updateMany({
      where: { id: draftId, status: "EXTRACTING" },
      data: {
        status: "FAILED",
        extractMs: Date.now() - startedAt,
        errorMessage: safeMsg,
      },
    });
    return { status: "FAILED", error: safeMsg };
  }
}
