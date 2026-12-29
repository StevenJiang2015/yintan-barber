import type { ToolFacts } from "@/core/agent/tool";
import { ToolError } from "@/core/agent/tool";
import type { StayPriceSegment, StayQuoteView } from "../cards";
import { addIsoDays, diffIsoDays, parseIsoDateUtc, type RentConfig, type SaleConfig } from "./config";

export const MAX_STAY_DAYS = 180;

/** 确定性计算单日基准价（优先级：specialDateRates > seasonalDailyRates > baseDailyCents） */
export function resolveDailyRate(
  config: RentConfig,
  isoDate: string,
): { label: string; dailyCents: number } {
  for (const sp of config.specialDateRates) {
    if (isoDate >= sp.start && isoDate <= sp.end) {
      return { label: sp.name, dailyCents: sp.dailyCents };
    }
  }
  const month = parseIsoDateUtc(isoDate).getUTCMonth() + 1;
  for (const sea of config.seasonalDailyRates) {
    if (sea.months.includes(month)) {
      return { label: sea.name, dailyCents: sea.dailyCents };
    }
  }
  return { label: "日常基准价", dailyCents: config.baseDailyCents };
}

/** 确定性按天算价引擎：逐日累加基准价 × 总天数最高档位折扣率（AI 绝不心算） */
export function calculateStayQuote(config: RentConfig, checkIn: string, checkOut: string): StayQuoteView {
  const days = diffIsoDays(checkIn, checkOut);
  if (days <= 0) throw new ToolError("退房日期必须晚于入住日期");
  if (days < config.minStayDays) {
    throw new ToolError(`该房源最少连住 ${config.minStayDays} 晚（当前选择 ${days} 晚）`);
  }
  if (days > MAX_STAY_DAYS) {
    throw new ToolError(`单次在线订档最长支持 ${MAX_STAY_DAYS} 天，更长租期可先约看房面谈`);
  }

  const bucketMap = new Map<string, StayPriceSegment>();
  let subtotalCents = 0;

  for (let i = 0; i < days; i++) {
    const day = addIsoDays(checkIn, i);
    const { label, dailyCents } = resolveDailyRate(config, day);
    subtotalCents += dailyCents;
    const key = `${label}:${dailyCents}`;
    const existing = bucketMap.get(key);
    if (existing) {
      existing.days += 1;
      existing.subtotalCents += dailyCents;
    } else {
      bucketMap.set(key, { label, days: 1, dailyCents, subtotalCents: dailyCents });
    }
  }

  // 匹配满足 days >= minDays 的最高门槛折扣档位
  const matchedDiscount = [...config.durationDiscounts]
    .filter((d) => days >= d.minDays)
    .sort((a, b) => b.minDays - a.minDays)[0];

  const discountRate = matchedDiscount?.rate ?? 1;
  const estPriceCents = Math.round(subtotalCents * discountRate);
  const avgDailyCents = Math.round(estPriceCents / days);
  const savedCents = Math.max(0, subtotalCents - estPriceCents);

  return {
    checkIn,
    checkOut,
    days,
    subtotalCents,
    discountRate,
    discountLabel: matchedDiscount?.label,
    estPriceCents,
    avgDailyCents,
    savedCents,
    depositCents: config.depositCents,
    utilityNote: config.utilityNote,
    segments: [...bucketMap.values()],
  };
}

/** 获取房源在“今天”对应的展示日价（元/晚起） */
export function currentDailyFromCents(config: RentConfig, todayIso: string): number {
  return resolveDailyRate(config, todayIso).dailyCents;
}

export function formatSalePriceText(config: SaleConfig): string {
  const n = Number.isInteger(config.listPriceWan) ? String(config.listPriceWan) : config.listPriceWan.toFixed(1).replace(/\.0$/, "");
  return `${n}万`;
}

/** 将算价或挂牌价登记到 V5a 确定性事实账本，防止 LLM 文本报出矛盾数字或折扣 */
export function factsFromQuote(quote?: StayQuoteView | null, saleConfig?: SaleConfig | null): ToolFacts {
  const amountsCents: number[] = [];
  const discountLabels: string[] = [];

  if (quote) {
    amountsCents.push(quote.estPriceCents, quote.avgDailyCents, quote.subtotalCents);
    if (quote.savedCents > 0) amountsCents.push(quote.savedCents);
    if (quote.depositCents > 0) amountsCents.push(quote.depositCents);
    for (const seg of quote.segments) {
      amountsCents.push(seg.dailyCents, seg.subtotalCents);
    }
    if (quote.discountLabel) discountLabels.push(quote.discountLabel);
    if (quote.discountRate < 1) {
      const zhe = Number((quote.discountRate * 10).toFixed(2));
      discountLabels.push(`${zhe}折`);
    }
  }

  if (saleConfig) {
    amountsCents.push(Math.round(saleConfig.listPriceWan * 10_000 * 100));
    if (saleConfig.unitPricePerSqm) amountsCents.push(Math.round(saleConfig.unitPricePerSqm * 100));
  }

  return { amountsCents, discountLabels };
}
