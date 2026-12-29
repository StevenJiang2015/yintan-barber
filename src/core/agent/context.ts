import type OpenAI from "openai";
import { saveSummary } from "../conversation";
import { db } from "../db";
import { getLlmClient, isLlmEnabled, resolveModel } from "../llm";
import type { Scene } from "../scene";

// 五层记忆上下文拼装器 + Token 预算裁剪 + 异步滚动摘要更新。
// 静态规则前缀始终置顶，保证百炼/OpenAI 前缀缓存稳定命中；历史窗口收紧为最近 8 条并按字符预算从最老逐条裁剪。

export const DEFAULT_MAX_HISTORY = 8;
export const DEFAULT_HISTORY_CHARS_BUDGET = 4000;
const SUMMARY_TRIGGER_MIN = 12;
const SUMMARY_REFRESH_EVERY = 6;

export type HistoryRecord = {
  role: string;
  content: string | null;
  cards: unknown;
};

/** 按静态前缀 → 可选滚动摘要 → 动态尾缀拼装缓存友好型 System Prompt */
export function buildSystemPrompt<Ctx, TSlots extends Record<string, unknown>, TAction, TCard>(
  scene: Scene<Ctx, TSlots, TAction, TCard>,
  ctx: Ctx,
  summary?: string | null,
): string {
  const summaryBlock = summary?.trim() ? `\n\n【历史对话摘要】\n${summary.trim()}` : "";
  if (scene.buildPromptParts) {
    const parts = scene.buildPromptParts(ctx);
    return `${parts.staticPrefix.trim()}${summaryBlock}\n\n${parts.dynamicTail.trim()}`.trim();
  }
  return `${scene.systemPrompt(ctx).trim()}${summaryBlock}`;
}

/**
 * 纯函数：根据硬字符预算裁剪历史消息（始终优先保留最新消息，从最旧一条逐条丢弃）。
 * 返回按时间正序排列的 OpenAI 消息列表（含 system 与当前 user 消息）。
 */
export function assembleContextMessages<Ctx, TSlots extends Record<string, unknown>, TAction, TCard>(params: {
  scene: Scene<Ctx, TSlots, TAction, TCard>;
  ctx: Ctx;
  historyAsc: readonly HistoryRecord[];
  currentText: string;
  summary?: string | null;
  maxHistory?: number;
  historyCharsBudget?: number;
}): OpenAI.ChatCompletionMessageParam[] {
  const maxHistory = params.maxHistory ?? DEFAULT_MAX_HISTORY;
  const budget = params.historyCharsBudget ?? DEFAULT_HISTORY_CHARS_BUDGET;

  const systemContent = buildSystemPrompt(params.scene, params.ctx, params.summary);
  const recent = params.historyAsc.slice(-maxHistory);

  const formatted: { role: "user" | "assistant"; content: string }[] = [];
  for (const m of recent) {
    const cardsSummary = ((m.cards as TCard[] | null) ?? []).map((c) => params.scene.formatCardForLLM(c)).join("");
    const content = `${m.content ?? ""}${cardsSummary}`.trim();
    if (!content) continue;
    formatted.push({ role: m.role === "user" ? "user" : "assistant", content });
  }

  // 从最新一条倒推累计字符数，超预算时从最旧消息开始丢弃，但至少保留最后 1 条
  const keptReversed: OpenAI.ChatCompletionMessageParam[] = [];
  let used = 0;
  for (let i = formatted.length - 1; i >= 0; i--) {
    const item = formatted[i];
    if (keptReversed.length > 0 && used + item.content.length > budget) break;
    keptReversed.push(item);
    used += item.content.length;
  }
  const kept = keptReversed.reverse();

  const lastRole = recent.at(-1)?.role;
  if (lastRole !== "user") {
    kept.push({ role: "user", content: params.currentText });
  }

  return [{ role: "system", content: systemContent }, ...kept];
}

/** 从数据库读取近 maxHistory 条消息并组装上下文 */
export async function loadContextMessages<Ctx, TSlots extends Record<string, unknown>, TAction, TCard>(params: {
  scene: Scene<Ctx, TSlots, TAction, TCard>;
  ctx: Ctx;
  conversationId: string;
  currentText: string;
  summary?: string | null;
  maxHistory?: number;
  historyCharsBudget?: number;
}): Promise<OpenAI.ChatCompletionMessageParam[]> {
  const maxHistory = params.maxHistory ?? DEFAULT_MAX_HISTORY;
  const rows = await db.message.findMany({
    where: { conversationId: params.conversationId },
    orderBy: { createdAt: "desc" },
    take: maxHistory,
    select: { role: true, content: true, cards: true },
  });
  return assembleContextMessages({
    scene: params.scene,
    ctx: params.ctx,
    historyAsc: rows.reverse(),
    currentText: params.currentText,
    summary: params.summary,
    maxHistory,
    historyCharsBudget: params.historyCharsBudget,
  });
}

/**
 * 异步滚动摘要更新（由 Next.js after() 后台触发，零用户等待延迟）：
 * 当会话消息总数 >= 12 且为 6 的倍数时，使用快模型将近期对话压缩为 <= 200 字偏好摘要写入 Conversation.summary。
 */
export async function maybeRefreshSummary(conversationId: string): Promise<boolean> {
  if (!isLlmEnabled()) return false;
  try {
    const total = await db.message.count({ where: { conversationId } });
    if (total < SUMMARY_TRIGGER_MIN || total % SUMMARY_REFRESH_EVERY !== 0) return false;

    const conv = await db.conversation.findUnique({
      where: { id: conversationId },
      select: { summary: true },
    });
    const recent = await db.message.findMany({
      where: { conversationId },
      orderBy: { createdAt: "desc" },
      take: 14,
      select: { role: true, content: true },
    });
    const transcript = recent
      .reverse()
      .filter((m) => m.content?.trim())
      .map((m) => `${m.role === "user" ? "用户" : m.role === "event" ? "系统" : "助手"}: ${m.content!.trim()}`)
      .join("\n");
    if (!transcript) return false;

    const client = getLlmClient();
    const res = await client.chat.completions.create({
      model: resolveModel("fast"),
      temperature: 0.2,
      max_tokens: 220,
      messages: [
        {
          role: "system",
          content: "你是对话记忆压缩器。请把已有摘要和最新对话合并为不超过 180 字的中文要点，仅保留用户的明确偏好、预算、人数、时间意向和未完成事项；不要编造数字。",
        },
        {
          role: "user",
          content: `${conv?.summary ? `【旧摘要】\n${conv.summary}\n\n` : ""}【近期对话】\n${transcript}`,
        },
      ],
    });
    const nextSummary = res.choices[0]?.message?.content?.trim();
    if (!nextSummary) return false;
    await saveSummary(conversationId, nextSummary.slice(0, 300));
    return true;
  } catch (err) {
    console.warn("[context] async summary refresh skipped", err);
    return false;
  }
}
