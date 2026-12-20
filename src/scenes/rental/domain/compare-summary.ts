import type { LlmChatClient } from "@/core/agent/runner";
import type { ToolFacts } from "@/core/agent/tool";
import { createFactLedger, FACT_CHECK_NOTICE_TEXT, recordFacts, verifyTurnFacts } from "@/core/agent/verify";
import type { KnowledgeSourcesCardData } from "@/core/cards";
import { getLlmClient, isLlmEnabled, resolveModel, type TokenUsage } from "@/core/llm";
import { loadEntitlement } from "@/core/plan";
import { checkDailyAiQuota, consumeQuota } from "@/core/quota";
import { searchKnowledge } from "@/core/rag";
import type { TurnTraceMeta } from "@/core/scene";
import { fmtPrice, todaySh } from "@/core/time";
import {
  RENTAL_SCENE_ID,
  type PropertySummary,
  type RentalIntent,
  type RentalSlots,
} from "../cards";
import { comparePropertiesByIds } from "./discovery";

/** 私域态按商户套餐 aiCompareDay 扣减每日 AI 对比额度；聚合态（无商户）直接放行 */
async function consumeProviderAiCompare(providerId: string | undefined): Promise<boolean> {
  if (!providerId) return true;
  const ent = await loadEntitlement(providerId);
  if (!ent || ent.state === "LAPSED") return false;
  const res = await consumeQuota(`ai:compare:${todaySh()}:p:${providerId}`, ent.limits.aiCompareDay, 25 * 3600 * 1000);
  return res.allowed;
}

const COMPARE_SYSTEM_PROMPT = `你是乳山银滩的资深找房与旅居顾问。用户刚在房源库里手动勾选了 2–3 套房源，请你直接基于给定 JSON 事实与小区资料做精简对比总结：
1. 输出 2–4 句简洁中文，直接给出核心差异与选购/选租建议（不重复罗列卡片里已有的冗长参数表）。
2. 严禁编造任何未在 JSON 中出现的价格、总价、日价、折扣、面积、供暖或配套。
3. 若用户有偏好（preferences），优先围绕偏好指出哪套更合适、哪套性价比更高。
4. 若某套暂无实拍视频，顺带提醒可预约 30 分钟微信视频实时带看。
5. 结尾给 1 句轻量的下一步建议（如点封面看实拍、约看房或算具体天数报价）。`;

export type CompareSummaryResult = {
  items: PropertySummary[];
  stayRange?: { checkIn: string; checkOut: string; days: number };
  content: string;
  facts: ToolFacts;
  sourcesCard?: KnowledgeSourcesCardData;
  traceMeta: TurnTraceMeta;
};

/** 确定性 0-Token 精简对比摘要（mock / 超配额 / LLM 异常时的零成本兜底） */
export function buildDeterministicComparisonSummary(
  items: readonly PropertySummary[],
  intent: RentalIntent,
  stayDays?: number,
): string {
  if (!items.length) return "未找到可对比的有效房源，请重新选择。";
  if (items.length === 1) {
    const p = items[0];
    const price = intent === "SALE" ? p.salePriceText : p.rentQuote ? fmtPrice(p.rentQuote.estPriceCents) : p.rentDailyFromText;
    return `当前展示「${p.communityName} · ${p.title}」（${p.layout}${price ? `，${price}` : ""}），点击下方按钮可直接查看详情或预约看房。`;
  }

  const parts: string[] = [];
  const label = intent === "SALE" ? "买卖" : stayDays ? `${stayDays} 天租住` : "租房";
  parts.push(`已为您整理所选 ${items.length} 套房源的${label}横向对比：`);

  const tags: string[] = [];
  const heatingItems = items.filter((p) => p.hasCentralHeating);
  if (heatingItems.length > 0 && heatingItems.length < items.length) {
    tags.push(`${heatingItems.map((p) => p.communityName).join("、")}通集中供暖`);
  } else if (heatingItems.length === items.length) {
    tags.push("均通集中供暖");
  }

  const seaItems = items.filter((p) => p.seaView);
  if (seaItems.length > 0 && seaItems.length < items.length) {
    tags.push(`${seaItems.map((p) => p.communityName).join("、")}可看海`);
  }

  const priced = items
    .map((p) => {
      if (intent === "SALE" && typeof p.saleListPriceWan === "number") {
        return { p, val: p.saleListPriceWan, text: p.salePriceText };
      }
      if (intent === "RENT" && p.rentQuote) {
        return { p, val: p.rentQuote.estPriceCents, text: fmtPrice(p.rentQuote.estPriceCents) };
      }
      return null;
    })
    .filter((x): x is { p: PropertySummary; val: number; text: string | undefined } => Boolean(x))
    .sort((a, b) => a.val - b.val);

  if (priced.length >= 2 && priced[0].text) {
    tags.push(`「${priced[0].p.title}」价格门槛更低（${priced[0].text}）`);
  }

  const videoCount = items.filter((p) => p.hasVideo).length;
  if (videoCount > 0 && videoCount < items.length) {
    tags.push(`其中 ${videoCount} 套带实拍视频，其余可约微信视频实时带看`);
  } else if (videoCount === 0) {
    tags.push("暂均无录播视频，可直接约顾问微信视频实时带看");
  }

  if (tags.length) parts.push(`${tags.join("；")}。`);
  parts.push("点击卡片封面可查看图文或实拍视频，满意随时预约看房或核算具体档期。");
  return parts.join("");
}

/**
 * 跳过第 1 轮工具循环的单次精简 LLM 对比总结：
 * 1. 确定性聚合房源硬参数与实时报价（强绑 scopeProviderId）；
 * 2. 检索命中房源所属小区的共享 RAG 亮点；
 * 3. 若启用 LLM 且日配额充足，直接发起单次无 tools 的流式总结，并用 V5a 事实账本核验；
 * 4. 任何降级条件（mock / 超配额 / 异常 / 空输出）均优雅回退 0-Token 确定性摘要。
 */
export async function summarizeSelectedComparison(opts: {
  propertyIds: readonly string[];
  cityId: string;
  scopeProviderId?: string;
  intent: RentalIntent;
  checkIn?: string;
  checkOut?: string;
  stayDays?: number;
  preferences?: RentalSlots["preferences"];
  userId: string;
  onStatus?: (msg: string) => void;
  onDelta?: (chunk: string) => void;
  onReset?: () => void;
  /** 可选钩子：在确定性聚合完成后、发起 LLM 前立刻回调（用于先推送对比卡） */
  onAggregated?: (data: {
    items: PropertySummary[];
    stayRange?: { checkIn: string; checkOut: string; days: number };
    sourcesCard?: KnowledgeSourcesCardData;
  }) => void;
  client?: LlmChatClient;
  consumeAiQuota?: () => Promise<boolean>;
}): Promise<CompareSummaryResult> {
  opts.onStatus?.("正在聚合所选房源参数与实时报价…");
  const compared = await comparePropertiesByIds({
    propertyIds: opts.propertyIds,
    cityId: opts.cityId,
    scopeProviderId: opts.scopeProviderId,
    intent: opts.intent,
    checkIn: opts.checkIn,
    checkOut: opts.checkOut,
    stayDays: opts.stayDays,
  });

  if (!compared.items.length) {
    const emptyText = "未找到可对比的有效房源，请重新选择。";
    opts.onDelta?.(emptyText);
    return {
      items: [],
      stayRange: compared.stayRange,
      content: emptyText,
      facts: {},
      traceMeta: { channel: "action" },
    };
  }

  // 检索所选房源所属小区的共享 RAG 亮点（纯同城共享知识，无跨商户风险）
  const communityNames = [...new Set(compared.items.map((p) => p.communityName))];
  const rag = await searchKnowledge(`${communityNames.join(" ")} 配套 特点 供暖`, {
    sceneId: RENTAL_SCENE_ID,
    cityId: opts.cityId,
    topK: 3,
  }).catch(() => ({ grounded: false as const, topScore: 0, mode: "lexical" as const, hits: [] }));

  const ragTopScore = rag.topScore || null;
  const ragHits = rag.grounded ? rag.hits : [];
  const sourcesCard: KnowledgeSourcesCardData | undefined = ragHits.length
    ? {
        type: "knowledge_sources",
        query: communityNames.join(" / "),
        sources: ragHits.map((h) => ({
          title: h.title,
          heading: h.heading || undefined,
          excerpt: h.content,
          score: h.score,
        })),
      }
    : undefined;

  const ledger = createFactLedger();
  const facts: ToolFacts = {
    ...compared.facts,
    ...(ragTopScore !== null ? { ragTopScore } : {}),
  };
  recordFacts(ledger, facts);

  opts.onAggregated?.({ items: compared.items, stayRange: compared.stayRange, sourcesCard });

  const fallbackText = buildDeterministicComparisonSummary(compared.items, opts.intent, compared.stayRange?.days ?? opts.stayDays);
  const canUseLlm = opts.client ? true : isLlmEnabled();

  if (!canUseLlm) {
    opts.onDelta?.(fallbackText);
    return {
      items: compared.items,
      stayRange: compared.stayRange,
      content: fallbackText,
      facts,
      sourcesCard,
      traceMeta: { channel: "action", fallbackReason: "llm_mock", ragTopScore },
    };
  }

  const userQuotaAllowed = opts.consumeAiQuota
    ? await opts.consumeAiQuota()
    : (await checkDailyAiQuota(opts.userId, RENTAL_SCENE_ID)).allowed;
  // 私域态额外按商户套餐的每日 AI 对比额度计量（防止换号刷商户成本）；LAPSED 直接走确定性对比
  const quotaAllowed = userQuotaAllowed && (await consumeProviderAiCompare(opts.scopeProviderId));

  if (!quotaAllowed) {
    opts.onDelta?.(fallbackText);
    return {
      items: compared.items,
      stayRange: compared.stayRange,
      content: fallbackText,
      facts,
      sourcesCard,
      traceMeta: { channel: "action", fallbackReason: "daily_quota", ragTopScore },
    };
  }

  const model = resolveModel("main");
  const client = opts.client ?? getLlmClient();
  const compactPayload = {
    intent: opts.intent,
    stayRange: compared.stayRange,
    ...(opts.preferences ? { preferences: opts.preferences } : {}),
    properties: compared.items.map((p) => ({
      id: p.id,
      title: p.title,
      community: `${p.districtName}·${p.communityName}`,
      layout: `${p.layout}/${p.areaSqm}㎡`,
      floor: p.floorInfo,
      heating: p.hasCentralHeating,
      elevator: p.hasElevator,
      seaView: p.seaView,
      beachM: p.beachDistanceM,
      salePrice: p.salePriceText,
      rentDailyFrom: p.rentDailyFromText,
      rentQuote: p.rentQuote
        ? {
            days: p.rentQuote.days,
            total: fmtPrice(p.rentQuote.estPriceCents),
            avgDaily: fmtPrice(p.rentQuote.avgDailyCents),
            discount: p.rentQuote.discountLabel,
          }
        : undefined,
      hasVideo: p.hasVideo,
      videoSec: p.videoDurationSec,
      videoNote: p.primaryVideo?.caption?.slice(0, 40),
      highlights: p.highlights,
    })),
    ragNotes: ragHits.map((h) => `${h.title}：${h.content.slice(0, 120)}`),
  };

  opts.onStatus?.("AI 正在结合您的偏好生成精简对比结论…");
  const startedAt = Date.now();
  let ttftMs: number | null = null;
  let content = "";
  let streamedAny = false;
  const usage: TokenUsage = { promptTokens: 0, cachedTokens: 0, completionTokens: 0 };

  try {
    const stream = await client.chat.completions.create({
      model,
      messages: [
        { role: "system", content: COMPARE_SYSTEM_PROMPT },
        { role: "user", content: JSON.stringify(compactPayload) },
      ],
      temperature: 0.3,
      max_tokens: 260,
      stream: true,
      stream_options: { include_usage: true },
    });

    for await (const chunk of stream) {
      if (chunk.usage) {
        usage.promptTokens += chunk.usage.prompt_tokens ?? 0;
        usage.completionTokens += chunk.usage.completion_tokens ?? 0;
        const cached =
          (chunk.usage as { prompt_tokens_details?: { cached_tokens?: number } }).prompt_tokens_details?.cached_tokens ?? 0;
        usage.cachedTokens += cached;
      }
      const delta = chunk.choices[0]?.delta?.content;
      if (delta) {
        if (ttftMs === null) ttftMs = Date.now() - startedAt;
        streamedAny = true;
        content += delta;
        opts.onDelta?.(delta);
      }
    }

    if (!content.trim()) {
      opts.onDelta?.(fallbackText);
      return {
        items: compared.items,
        stayRange: compared.stayRange,
        content: fallbackText,
        facts,
        sourcesCard,
        traceMeta: { channel: "fallback", model, usage, ragTopScore, ttftMs, fallbackReason: "empty_reply" },
      };
    }

    const check = verifyTurnFacts(content, ledger);
    if (!check.ok) {
      content += FACT_CHECK_NOTICE_TEXT;
      opts.onDelta?.(FACT_CHECK_NOTICE_TEXT);
    }

    return {
      items: compared.items,
      stayRange: compared.stayRange,
      content,
      facts,
      sourcesCard,
      traceMeta: {
        channel: "llm",
        model,
        usage,
        ragTopScore,
        factCheckMismatch: !check.ok,
        ttftMs,
      },
    };
  } catch (err) {
    console.warn("[rental:compare-summary] LLM 对比总结失败，回退确定性摘要", err);
    if (streamedAny) {
      opts.onReset?.();
    }
    opts.onDelta?.(fallbackText);
    const reason = err instanceof Error ? err.message.slice(0, 120) : "llm_error";
    return {
      items: compared.items,
      stayRange: compared.stayRange,
      content: fallbackText,
      facts,
      sourcesCard,
      traceMeta: { channel: "fallback", model, usage, ragTopScore, ttftMs, fallbackReason: reason },
    };
  }
}
