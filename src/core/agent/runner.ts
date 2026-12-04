import OpenAI from "openai";
import type { StreamEvent } from "../cards";
import { db } from "../db";
import { env } from "../env";
import type { Scene, Turn, TurnWriter } from "../scene";
import { formatToolError, toOpenAITools, type ToolDef, type ToolOutput } from "./tool";

export type { Turn };
export type Emit<TCard> = (e: StreamEvent<TCard>) => void;

const LLM_TIMEOUT_MS = 20000;
const MAX_TOOL_ROUNDS = 4;

/** 一轮对话的输出收集器：边生成边推送到前端，结束后整体入库 */
class Out<TCard> implements TurnWriter<TCard> {
  turn: Turn<TCard> = { content: "", cards: [], suggestions: [] };
  constructor(private emit: Emit<TCard>) {}
  say(text: string) {
    this.turn.content += text;
    this.emit({ t: "text", d: text });
  }
  apply(o: ToolOutput<TCard>) {
    for (const c of o.cards ?? []) {
      this.turn.cards.push(c);
      this.emit({ t: "card", d: c });
    }
    if (o.suggestions?.length) this.suggest(o.suggestions);
  }
  suggest(list: readonly string[]) {
    this.turn.suggestions = list.slice(0, 4);
    this.emit({ t: "suggest", d: this.turn.suggestions });
  }
}

/** 确定性通道：按钮与卡片结构化动作，直接交由场景处理，不调用大模型 */
export async function runSceneAction<Ctx, TSlots extends Record<string, unknown>, TAction, TCard>(
  scene: Scene<Ctx, TSlots, TAction, TCard>,
  ctx: Ctx,
  action: TAction,
  emit: Emit<TCard>,
): Promise<Turn<TCard>> {
  const out = new Out(emit);
  await scene.runAction(ctx, action, out);
  return out.turn;
}

/** 大模型通道：OpenAI 兼容接口 + 流式 Function Calling 循环（工具定义由场景 Zod schema 自动生成） */
export async function runSceneLLM<Ctx, TSlots extends Record<string, unknown>, TAction, TCard>(
  scene: Scene<Ctx, TSlots, TAction, TCard>,
  ctx: Ctx,
  conversationId: string,
  text: string,
  emit: Emit<TCard>,
): Promise<Turn<TCard>> {
  const e = env();
  const client = new OpenAI({ apiKey: e.DASHSCOPE_API_KEY, baseURL: e.DASHSCOPE_BASE_URL, timeout: LLM_TIMEOUT_MS, maxRetries: 1 });
  const toolDefs = toOpenAITools(scene.tools);
  const toolMap = new Map<string, ToolDef<Ctx, TCard>>(scene.tools.map((t) => [t.name, t]));

  const history = await db.message.findMany({ where: { conversationId }, orderBy: { createdAt: "desc" }, take: 16 });
  const messages: OpenAI.ChatCompletionMessageParam[] = [{ role: "system", content: scene.systemPrompt(ctx) }];
  for (const m of history.reverse()) {
    const cardsSummary = ((m.cards as TCard[] | null) ?? []).map((c) => scene.formatCardForLLM(c)).join("");
    const content = `${m.content ?? ""}${cardsSummary}`.trim();
    if (!content) continue;
    messages.push(m.role === "user" ? { role: "user", content } : { role: "assistant", content });
  }
  if (history.at(-1)?.role !== "user") messages.push({ role: "user", content: text });

  const out = new Out(emit);
  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const stream = await client.chat.completions.create({ model: e.LLM_MODEL, messages, tools: toolDefs, stream: true });
    let content = "";
    const calls: { id: string; name: string; args: string }[] = [];
    for await (const chunk of stream) {
      const delta = chunk.choices[0]?.delta;
      if (!delta) continue;
      if (delta.content) {
        content += delta.content;
        out.say(delta.content);
      }
      for (const tc of delta.tool_calls ?? []) {
        const slot = (calls[tc.index] ??= { id: "", name: "", args: "" });
        if (tc.id) slot.id = tc.id;
        if (tc.function?.name) slot.name += tc.function.name;
        if (tc.function?.arguments) slot.args += tc.function.arguments;
      }
    }
    if (!calls.length) break;
    messages.push({
      role: "assistant",
      content: content || null,
      tool_calls: calls.map((c) => ({ id: c.id, type: "function" as const, function: { name: c.name, arguments: c.args || "{}" } })),
    });
    for (const c of calls) {
      let result: unknown;
      try {
        const tool = toolMap.get(c.name);
        if (!tool) throw new Error(`未知工具 ${c.name}`);
        const o = await tool.execute(ctx, JSON.parse(c.args || "{}"));
        out.apply(o);
        result = o.result;
      } catch (err) {
        result = { error: formatToolError(err) };
      }
      messages.push({ role: "tool", tool_call_id: c.id, content: JSON.stringify(result) });
    }
  }
  if (!out.turn.content && !out.turn.cards.length) out.say(scene.emptyReplyText);
  return out.turn;
}

/** 自由文本入口：前置拦截 → 优先大模型 → 失败自动降级到场景规则引擎 */
export async function runSceneText<Ctx, TSlots extends Record<string, unknown>, TAction, TCard>(
  scene: Scene<Ctx, TSlots, TAction, TCard>,
  ctx: Ctx,
  conversationId: string,
  text: string,
  emit: Emit<TCard>,
): Promise<Turn<TCard>> {
  if (scene.interceptText) {
    const interceptedOut = new Out(emit);
    if (await scene.interceptText(ctx, text, interceptedOut)) {
      return interceptedOut.turn;
    }
  }

  const e = env();
  if (e.LLM_MODE === "dashscope" && e.DASHSCOPE_API_KEY) {
    try {
      return await runSceneLLM(scene, ctx, conversationId, text, emit);
    } catch (err) {
      console.error(`[agent:${scene.id}] LLM 调用失败，降级为规则引擎`, err);
      emit({ t: "text", d: "（AI 繁忙，已切换为快捷模式）" });
    }
  }
  const out = new Out(emit);
  await scene.runFallback(ctx, text, out);
  return out.turn;
}
