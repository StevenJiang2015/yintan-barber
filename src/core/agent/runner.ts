import OpenAI from "openai";
import type { StreamEvent } from "../cards";
import { db } from "../db";
import { env } from "../env";
import type { Scene, Turn, TurnWriter } from "../scene";
import { formatToolError, serializeToolResult, ToolError, toOpenAITools, type ToolDef, type ToolOutput } from "./tool";

export type { Turn };
export type Emit<TCard> = (e: StreamEvent<TCard>) => void;

const LLM_TIMEOUT_MS = 20000;
/** 允许调用工具的最大轮数；之后另有一轮禁用工具的强制收尾 */
const MAX_TOOL_ROUNDS = 5;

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

export type ToolTrace = { name: string; args: string; ms: number; ok: boolean; error?: string };
export type RoundTrace = { round: number; llmMs: number; chars: number; forcedFinal: boolean; tools: ToolTrace[] };
export type TraceLogger = (entry: Record<string, unknown>) => void;
export type StreamFactory = (req: {
  messages: OpenAI.ChatCompletionMessageParam[];
  tools: OpenAI.ChatCompletionFunctionTool[];
  toolChoice: "auto" | "none";
}) => Promise<AsyncIterable<OpenAI.ChatCompletionChunk>>;

const defaultLogger: TraceLogger = (entry) => console.info(`[agent] ${JSON.stringify(entry)}`);
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

/**
 * 工具循环：模型决定调用哪些工具 → 执行并回填结果 → 进入下一轮，直到模型不再调用工具。
 * 最多 MAX_TOOL_ROUNDS 轮可用工具，随后追加一轮 tool_choice:"none" 强制模型基于已有结果给出文字收尾。
 */
export async function runToolLoop<Ctx, TCard>(o: {
  sceneId: string;
  ctx: Ctx;
  tools: readonly ToolDef<Ctx, TCard>[];
  messages: OpenAI.ChatCompletionMessageParam[];
  out: TurnWriter<TCard>;
  createStream: StreamFactory;
  log?: TraceLogger;
}): Promise<{ rounds: RoundTrace[]; capped: boolean }> {
  const { sceneId, ctx, messages, out } = o;
  const log = o.log ?? defaultLogger;
  const toolDefs = toOpenAITools(o.tools);
  const toolMap = new Map<string, ToolDef<Ctx, TCard>>(o.tools.map((t) => [t.name, t]));
  const rounds: RoundTrace[] = [];
  let capped = false;

  for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
    const forcedFinal = round === MAX_TOOL_ROUNDS;
    const trace: RoundTrace = { round, llmMs: 0, chars: 0, forcedFinal, tools: [] };
    rounds.push(trace);

    const calls: { id: string; name: string; args: string }[] = [];
    let content = "";
    const llmStart = Date.now();
    try {
      const stream = await o.createStream({ messages, tools: toolDefs, toolChoice: forcedFinal ? "none" : "auto" });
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
    } catch (err) {
      trace.llmMs = Date.now() - llmStart;
      log({ scene: sceneId, event: "llm_error", round, ms: trace.llmMs, error: clip(err instanceof Error ? err.message : String(err), 300) });
      throw err;
    }
    trace.llmMs = Date.now() - llmStart;
    trace.chars = content.length;

    if (forcedFinal && calls.length) capped = true;
    if (!calls.length || forcedFinal) {
      log({ scene: sceneId, event: "round", ...trace });
      break;
    }

    messages.push({
      role: "assistant",
      content: content || null,
      tool_calls: calls.map((c) => ({ id: c.id, type: "function" as const, function: { name: c.name, arguments: c.args || "{}" } })),
    });
    for (const c of calls) {
      const start = Date.now();
      let result: unknown;
      const entry: ToolTrace = { name: c.name, args: clip(c.args, 300), ms: 0, ok: true };
      try {
        const tool = toolMap.get(c.name);
        if (!tool) throw new ToolError(`未知工具 ${c.name}`);
        let args: unknown;
        try {
          args = JSON.parse(c.args || "{}");
        } catch {
          throw new ToolError("参数不是合法的 JSON");
        }
        const res = await tool.execute(ctx, args);
        out.apply(res);
        result = res.result;
      } catch (err) {
        result = { error: formatToolError(err) };
        entry.ok = false;
        entry.error = clip(err instanceof Error ? err.message : String(err), 300);
      }
      entry.ms = Date.now() - start;
      trace.tools.push(entry);
      messages.push({ role: "tool", tool_call_id: c.id, content: serializeToolResult(result) });
    }
    log({ scene: sceneId, event: "round", ...trace });
  }
  if (capped) log({ scene: sceneId, event: "capped", note: "收尾轮模型仍请求调用工具，已忽略" });
  return { rounds, capped };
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
  const start = Date.now();
  const { rounds, capped } = await runToolLoop({
    sceneId: scene.id,
    ctx,
    tools: scene.tools,
    messages,
    out,
    createStream: ({ messages, tools, toolChoice }) =>
      client.chat.completions.create({ model: e.LLM_MODEL, messages, tools, tool_choice: toolChoice, stream: true }),
  });
  const empty = !out.turn.content && !out.turn.cards.length;
  if (empty) out.say(scene.emptyReplyText);
  console.info(
    `[agent] ${JSON.stringify({ scene: scene.id, event: "turn", model: e.LLM_MODEL, rounds: rounds.length, tools: rounds.flatMap((r) => r.tools.map((t) => t.name)), capped, empty, degraded: false, ms: Date.now() - start })}`,
  );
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
      console.info(`[agent] ${JSON.stringify({ scene: scene.id, event: "turn", degraded: true, reason: "llm_error" })}`);
      emit({ t: "text", d: "（AI 繁忙，已切换为快捷模式）" });
    }
  }
  const out = new Out(emit);
  await scene.runFallback(ctx, text, out);
  return out.turn;
}
