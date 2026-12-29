import OpenAI from "openai";
import { env } from "../env";

export type ModelTier = "fast" | "main";

export type TokenUsage = {
  promptTokens: number;
  cachedTokens: number;
  completionTokens: number;
};

const LLM_TIMEOUT_MS = 20_000;
const EMBED_BATCH_SIZE = 10;

let cachedClient: { key: string; client: OpenAI } | undefined;

/** 判断当前环境是否启用真实大模型调用（否则走 mock / 规则降级） */
export function isLlmEnabled(): boolean {
  const e = env();
  return e.LLM_MODE === "dashscope" && Boolean(e.DASHSCOPE_API_KEY);
}

/** 根据双档路由级别解析模型名（fast: 补槽/摘要；main: 复杂咨询/多维对比） */
export function resolveModel(tier: ModelTier = "main"): string {
  const e = env();
  return tier === "fast" ? e.LLM_FAST_MODEL : e.LLM_MODEL;
}

/** OpenAI 兼容单例客户端（按 apiKey + baseURL 缓存，避免每轮重建连接） */
export function getLlmClient(): OpenAI {
  const e = env();
  const key = `${e.DASHSCOPE_API_KEY}|${e.DASHSCOPE_BASE_URL}`;
  if (cachedClient && cachedClient.key === key) return cachedClient.client;
  const client = new OpenAI({
    apiKey: e.DASHSCOPE_API_KEY,
    baseURL: e.DASHSCOPE_BASE_URL,
    timeout: LLM_TIMEOUT_MS,
    maxRetries: 1,
  });
  cachedClient = { key, client };
  return client;
}

/**
 * 批量文本向量化：每批最多 10 条（兼容百炼 Embedding 上限），维度默认 512。
 * mock 或未配置 Key 时返回空向量数组，由 core/rag 自动降级为纯 Bigram 词法检索。
 */
export async function embedTexts(texts: readonly string[]): Promise<number[][]> {
  if (!texts.length) return [];
  const e = env();
  if (!isLlmEnabled() || !e.LLM_EMBED_MODEL.trim()) return texts.map(() => []);

  const client = getLlmClient();
  const out: number[][] = [];

  for (let i = 0; i < texts.length; i += EMBED_BATCH_SIZE) {
    const batch = texts.slice(i, i + EMBED_BATCH_SIZE).map((t) => t.trim() || " ");
    const res = await client.embeddings.create({
      model: e.LLM_EMBED_MODEL,
      input: batch,
      dimensions: e.LLM_EMBED_DIMENSIONS,
    });
    const sorted = [...res.data].sort((a, b) => a.index - b.index);
    for (const item of sorted) {
      out.push(item.embedding);
    }
  }
  return out;
}

/** 单条文本向量化便捷封装 */
export async function embedQuery(text: string): Promise<number[]> {
  const [vec] = await embedTexts([text]);
  return vec ?? [];
}

/**
 * 主流通义模型参考单价（单位：元 / 百万 Token）。
 * 计算结果以整数微元（1 元 = 1,000,000 微元）存储，避免浮点精度误差。
 */
const MODEL_PRICE_CNY_PER_M: Record<string, { input: number; cached: number; output: number }> = {
  "qwen-turbo": { input: 0.3, cached: 0.06, output: 0.6 },
  "qwen-flash": { input: 0.15, cached: 0.03, output: 1.5 },
  "qwen-plus": { input: 0.8, cached: 0.16, output: 2.0 },
  "qwen-max": { input: 2.4, cached: 0.48, output: 9.6 },
};

function lookupModelPrice(model: string) {
  const lower = model.toLowerCase();
  for (const [prefix, price] of Object.entries(MODEL_PRICE_CNY_PER_M)) {
    if (lower.startsWith(prefix)) return price;
  }
  // 兼容 qwen3.8-flash / qwen3-plus / qwen3-max / qwen3-turbo 等带版本号的模型名
  if (lower.includes("flash")) return MODEL_PRICE_CNY_PER_M["qwen-flash"];
  if (lower.includes("turbo")) return MODEL_PRICE_CNY_PER_M["qwen-turbo"];
  if (lower.includes("max")) return MODEL_PRICE_CNY_PER_M["qwen-max"];
  return MODEL_PRICE_CNY_PER_M["qwen-plus"];
}

/** 估算本次对话成本（微元：1 CNY = 1_000_000 microCNY） */
export function estimateCostMicroCny(model: string | null | undefined, usage: TokenUsage): number {
  if (!model) return 0;
  const price = lookupModelPrice(model);
  const uncachedPrompt = Math.max(0, usage.promptTokens - usage.cachedTokens);
  const micro =
    uncachedPrompt * price.input +
    usage.cachedTokens * price.cached +
    usage.completionTokens * price.output;
  return Math.round(micro);
}
