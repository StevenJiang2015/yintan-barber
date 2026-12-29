import type { ToolFacts } from "./tool";

// V5a 输出侧确定性事实账本核验（<1ms、0 Token）：
// 核对 LLM 文本输出中的金额与折扣表达是否均可溯源至本轮工具登记的确定性事实账本。

export type FactLedger = {
  amountsCents: number[];
  discountRates: number[];
  entityNames: string[];
  ragTopScore: number | null;
};

export type FactMismatch = {
  kind: "amount" | "discount";
  raw: string;
  normalized: number;
};

export type FactCheckResult = {
  ok: boolean;
  mismatches: FactMismatch[];
};

export const FACT_CHECK_NOTICE_TEXT = "\n\n（注：具体价格与折扣请以上方卡片核算结果为准）";

const CN_DIGITS: Record<string, string> = {
  零: "0",
  一: "1",
  二: "2",
  两: "2",
  三: "3",
  四: "4",
  五: "5",
  六: "6",
  七: "7",
  八: "8",
  九: "9",
};

export function createFactLedger(): FactLedger {
  return { amountsCents: [], discountRates: [], entityNames: [], ragTopScore: null };
}

/** 将折扣表达（如 "7.2折"、"85折"、"九折"、"9折"）归一为 (0, 1) 之间的折扣率 */
export function parseDiscountRate(raw: string): number | null {
  const s = raw.replace(/\s+/g, "").replace(/打/g, "");
  const mNum = /(\d+(?:\.\d+)?)\s*折/.exec(s);
  if (mNum) {
    const val = Number(mNum[1]);
    if (!Number.isFinite(val) || val <= 0) return null;
    if (val < 10) return Number((val / 10).toFixed(4));
    if (val < 100) return Number((val / 100).toFixed(4));
    return null;
  }
  const mCn = /([一二两三四五六七八九])(?:点([一二三四五六七八九]))?折/.exec(s);
  if (mCn) {
    const intPart = CN_DIGITS[mCn[1]];
    const decPart = mCn[2] ? `.${CN_DIGITS[mCn[2]]}` : "";
    const val = Number(`${intPart}${decPart}`);
    return Number((val / 10).toFixed(4));
  }
  return null;
}

/** 将单次工具产出的 facts 登记到本轮事实账本 */
export function recordFacts(ledger: FactLedger, facts?: ToolFacts): void {
  if (!facts) return;
  for (const c of facts.amountsCents ?? []) {
    if (Number.isFinite(c) && !ledger.amountsCents.includes(c)) ledger.amountsCents.push(c);
  }
  for (const label of facts.discountLabels ?? []) {
    const rate = parseDiscountRate(label);
    if (rate !== null && !ledger.discountRates.includes(rate)) ledger.discountRates.push(rate);
  }
  for (const name of facts.entityNames ?? []) {
    if (name && !ledger.entityNames.includes(name)) ledger.entityNames.push(name);
  }
  if (typeof facts.ragTopScore === "number" && Number.isFinite(facts.ragTopScore)) {
    ledger.ragTopScore = ledger.ragTopScore === null ? facts.ragTopScore : Math.max(ledger.ragTopScore, facts.ragTopScore);
  }
}

/** 从回复文本中提取明确带货币/价格单位的金额（单位：分） */
export function extractAmountsCents(text: string): { raw: string; cents: number }[] {
  const out: { raw: string; cents: number }[] = [];
  // 匹配：¥4,320 / ¥3888 / ￥150.5 / 4320元 / 150块 / 128万 / 150/晚 / 150/天
  const re = /(?:[¥￥]\s*(\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)(\s*万)?)|(\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)\s*(万元|万|元|块|\/晚|\/天|\/日|\/月)/g;
  for (const m of text.matchAll(re)) {
    const raw = m[0];
    const numStr = (m[1] ?? m[3] ?? "").replace(/,/g, "");
    const unit = (m[2] ?? m[4] ?? "").trim();
    const num = Number(numStr);
    if (!Number.isFinite(num) || num <= 0) continue;
    const multiplier = unit.startsWith("万") ? 10_000 : 1;
    out.push({ raw, cents: Math.round(num * multiplier * 100) });
  }
  return out;
}

/** 从回复文本中提取折扣表达 */
export function extractDiscounts(text: string): { raw: string; rate: number }[] {
  const out: { raw: string; rate: number }[] = [];
  const re = /(?:\d+(?:\.\d+)?|[一二两三四五六七八九](?:点[一二三四五六七八九])?)\s*折/g;
  for (const m of text.matchAll(re)) {
    const rate = parseDiscountRate(m[0]);
    if (rate !== null) out.push({ raw: m[0], rate });
  }
  return out;
}

/**
 * 核对回复文本中的金额与折扣是否均可溯源至本轮事实账本：
 * - 若本轮无任何已登记账本事实（如闲聊、旧场景未上报 facts），直接放行；
 * - 金额允许 ±100 分（±1 元）四舍五入容差，兼容“约 144 元/天”；
 * - 折扣允许 ±0.005 容差。
 */
export function verifyTurnFacts(replyText: string, ledger: FactLedger): FactCheckResult {
  if (!replyText.trim()) return { ok: true, mismatches: [] };
  const hasAmounts = ledger.amountsCents.length > 0;
  const hasDiscounts = ledger.discountRates.length > 0;
  if (!hasAmounts && !hasDiscounts) return { ok: true, mismatches: [] };

  const mismatches: FactMismatch[] = [];

  if (hasAmounts) {
    for (const item of extractAmountsCents(replyText)) {
      const matched = ledger.amountsCents.some((known) => {
        const tol = Math.max(100, Math.round(known * 0.005));
        return Math.abs(known - item.cents) <= tol;
      });
      if (!matched) {
        mismatches.push({ kind: "amount", raw: item.raw, normalized: item.cents });
      }
    }
  }

  if (hasDiscounts) {
    for (const item of extractDiscounts(replyText)) {
      const matched = ledger.discountRates.some((known) => Math.abs(known - item.rate) <= 0.005);
      if (!matched) {
        mismatches.push({ kind: "discount", raw: item.raw, normalized: item.rate });
      }
    }
  }

  return { ok: mismatches.length === 0, mismatches };
}
