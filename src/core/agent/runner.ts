import type OpenAI from "openai";
import { z } from "zod";
import { mergeKnowledgeSourcesCards, type StreamEvent } from "../cards";
import {
  getLlmClient,
  isLlmEnabled,
  resolveModel,
  type ModelTier,
  type TokenUsage,
  type ToolCallTrace,
  type TraceChannel,
} from "../llm";
import type { Scene, Turn, TurnWriter } from "../scene";
import { loadContextMessages } from "./context";
import {
  formatToolError,
  serializeToolResult,
  ToolError,
  toOpenAITools,
  type ToolDef,
  type ToolKind,
  type ToolOutput,
} from "./tool";
import { createFactLedger, FACT_CHECK_NOTICE_TEXT, recordFacts, verifyTurnFacts, type FactLedger } from "./verify";

export type { Turn };
export type Emit<TCard> = (e: StreamEvent<TCard>) => void;

/** 默认总轮数：模型请求次数上限，其中最后一轮固定为禁用工具的强制文字收尾（场景可通过 Scene.llm.maxRounds 覆盖） */
export const DEFAULT_MAX_ROUNDS = 5;
/** 默认单轮回复 token 上限（场景可通过 Scene.llm.maxOutputTokens 覆盖） */
export const DEFAULT_MAX_OUTPUT_TOKENS = 450;
/** 整轮对话总时限：超时前会提前切入强制收尾，仍超时则中断并降级 */
export const TURN_TIMEOUT_MS = 40_000;
/** 距总时限不足该时长时不再调用工具，直接让模型文字收尾 */
const WRAP_UP_RESERVE_MS = 8_000;
const SINGLE_TOOL_TIMEOUT_MS = 8_000;
const FAST_MODEL_UPGRADE_ERRORS = 2;

export class TurnTimeoutError extends Error {
  constructor() {
    super("对话总时限超时");
  }
}

export type ToolTrace = { name: string; args: string; ms: number; ok: boolean; error?: string };
export type RoundTrace = { round: number; llmMs: number; chars: number; forcedFinal: boolean; tools: ToolTrace[] };
export type TraceLogger = (entry: Record<string, unknown>) => void;
export type StreamFactory = (req: {
  messages: OpenAI.ChatCompletionMessageParam[];
  tools: OpenAI.ChatCompletionFunctionTool[];
  toolChoice: "auto" | "none";
  /** 到达整轮总时限时触发中断 */
  signal?: AbortSignal;
}) => Promise<AsyncIterable<OpenAI.ChatCompletionChunk>>;

export type RunMeta = {
  channel: TraceChannel;
  model?: string;
  toolRounds: number;
  toolCalls: ToolCallTrace[];
  usage: TokenUsage;
  ragTopScore: number | null;
  factCheckMismatch: boolean;
  ttftMs: number | null;
  fallbackReason?: string;
};

export type RunTurnResult<TCard> = {
  turn: Turn<TCard>;
  meta: RunMeta;
};

/** 供测试注入的最小 OpenAI Chat Completions 客户端契约 */
export type LlmChatClient = Pick<OpenAI, "chat">;

export type RunLlmOptions = {
  summary?: string | null;
  messages?: OpenAI.ChatCompletionMessageParam[];
  client?: LlmChatClient;
  modelTier?: ModelTier;
  /** 本次对话允许的最大总轮数（含强制收尾轮），缺省取场景配置或 DEFAULT_MAX_ROUNDS */
  maxRounds?: number;
  /** 整轮对话总时限（毫秒），缺省 TURN_TIMEOUT_MS */
  totalTimeoutMs?: number;
};

export type RunTextOptions = RunLlmOptions & {
  /** 仅在真正要调用真实 LLM 前触发一次配额扣减；返回 false 时静默降级至规则引擎 */
  consumeAiQuota?: () => Promise<boolean>;
};

const defaultLogger: TraceLogger = (entry) => console.info(`[agent] ${JSON.stringify(entry)}`);
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

function emptyUsage(): TokenUsage {
  return { promptTokens: 0, cachedTokens: 0, completionTokens: 0 };
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ToolError(`工具 ${label} 执行超时`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/** 一轮对话的输出收集器：边生成边推送到前端，结束后整体入库 */
class Out<TCard> implements TurnWriter<TCard> {
  turn: Turn<TCard> = { content: "", cards: [], suggestions: [] };
  hasStreamedContent = false;
  constructor(private emit: Emit<TCard>, public readonly clientIp?: string) {}

  say(text: string) {
    if (!text) return;
    this.hasStreamedContent = true;
    this.turn.content += text;
    this.emit({ t: "text", d: text });
  }

  status(text: string) {
    if (!text) return;
    this.emit({ t: "status", d: text });
  }

  reset() {
    this.turn.content = "";
    this.turn.cards = [];
    this.hasStreamedContent = false;
    this.emit({ t: "reset" });
  }

  apply(o: ToolOutput<TCard>) {
    for (const c of o.cards ?? []) {
      this.turn.cards.push(c);
      this.emit({ t: "card", d: c });
    }
    if (this.turn.cards.length > 1) {
      this.turn.cards = mergeKnowledgeSourcesCards(this.turn.cards as unknown as { type: string }[]) as unknown as TCard[];
    }
    if (o.suggestions?.length) this.suggest(o.suggestions);
  }

  suggest(list: readonly string[]) {
    this.turn.suggestions = list.slice(0, 4);
    this.emit({ t: "suggest", d: this.turn.suggestions });
  }
}

type PendingCall = { id: string; name: string; args: string };

type ToolExecOutcome<TCard> = {
  id: string;
  kind: ToolKind;
  output?: ToolOutput<TCard>;
  result: unknown;
  trace: ToolTrace;
  isZodError: boolean;
};

/** 单次工具执行封装（含 8s 超时、JSON 容错、ToolError/Zod 脱敏与服务端原始错误日志） */
async function executeOneTool<Ctx, TCard>(
  toolMap: Map<string, ToolDef<Ctx, TCard>>,
  ctx: Ctx,
  call: PendingCall,
  statusFn: (text: string) => void,
): Promise<ToolExecOutcome<TCard>> {
  const start = Date.now();
  const tool = toolMap.get(call.name);
  const kind: ToolKind = tool?.kind ?? "read";
  const trace: ToolTrace = { name: call.name, args: clip(call.args, 300), ms: 0, ok: true };

  try {
    if (!tool) throw new ToolError(`未知工具 ${call.name}`);
    let args: unknown;
    try {
      args = JSON.parse(call.args || "{}");
    } catch {
      throw new ToolError("参数不是合法的 JSON");
    }
    const output = await withTimeout(
      tool.execute(ctx, args, { status: statusFn }),
      SINGLE_TOOL_TIMEOUT_MS,
      tool.name,
    );
    trace.ms = Date.now() - start;
    return { id: call.id, kind, output, result: output.result, trace, isZodError: false };
  } catch (err) {
    trace.ms = Date.now() - start;
    trace.ok = false;
    trace.error = clip(err instanceof Error ? err.message : String(err), 300);
    return {
      id: call.id,
      kind,
      result: { error: formatToolError(err) },
      trace,
      isZodError: err instanceof z.ZodError,
    };
  }
}

/** 确定性通道：按钮与卡片结构化动作，直接交由场景处理，不调用大模型 */
export async function runSceneAction<Ctx, TSlots extends Record<string, unknown>, TAction, TCard>(
  scene: Scene<Ctx, TSlots, TAction, TCard>,
  ctx: Ctx,
  action: TAction,
  emit: Emit<TCard>,
  opts?: { clientIp?: string },
): Promise<Turn<TCard>> {
  const out = new Out(emit, opts?.clientIp);
  try {
    await scene.runAction(ctx, action, out);
  } catch (err) {
    // ToolError 是可以直接转述给用户的业务提示（如“该时段顾问已被约满”），不能被通用报错吞掉
    if (err instanceof ToolError) {
      out.say(err.message);
    } else {
      throw err;
    }
  }
  return out.turn;
}

/**
 * 单体 Agent v2 核心工具循环：
 * - draft 顺序 → read 并发（Promise.allSettled + 8s 超时）→ propose 顺序执行；
 * - 工具结果经 serializeToolResult 截断防 Token 失控，异常经 formatToolError 脱敏；
 * - 总共最多 maxRounds 次模型请求，最后一轮固定 tool_choice:"none" 强制文字收尾并忽略越权工具调用；
 * - 整轮总时限 totalTimeoutMs：剩余时间不足时提前强制收尾，到点仍未完成则中断并抛 TurnTimeoutError 交由外层降级；
 * - 全程采集用量、首字延迟、事实账本与逐轮结构化日志。
 */
export async function runToolLoop<Ctx, TCard>(o: {
  sceneId: string;
  ctx: Ctx;
  tools: readonly ToolDef<Ctx, TCard>[];
  messages: OpenAI.ChatCompletionMessageParam[];
  out: TurnWriter<TCard>;
  createStream: StreamFactory;
  log?: TraceLogger;
  maxRounds?: number;
  totalTimeoutMs?: number;
  ledger?: FactLedger;
  onRoundComplete?: (info: { round: number; hadZodError: boolean }) => void;
}): Promise<{
  rounds: RoundTrace[];
  capped: boolean;
  usage: TokenUsage;
  ttftMs: number | null;
  toolCalls: ToolCallTrace[];
}> {
  const { sceneId, ctx, messages, out } = o;
  const log = o.log ?? defaultLogger;
  const maxRounds = Math.max(1, o.maxRounds ?? DEFAULT_MAX_ROUNDS);
  const totalTimeoutMs = o.totalTimeoutMs ?? TURN_TIMEOUT_MS;
  const wrapUpReserveMs = Math.min(WRAP_UP_RESERVE_MS, Math.floor(totalTimeoutMs / 3));
  const toolDefs = toOpenAITools(o.tools);
  const toolMap = new Map<string, ToolDef<Ctx, TCard>>(o.tools.map((t) => [t.name, t]));
  const rounds: RoundTrace[] = [];
  const toolCalls: ToolCallTrace[] = [];
  const usage = emptyUsage();
  const loopStartedAt = Date.now();
  const deadlineAt = loopStartedAt + totalTimeoutMs;
  let ttftMs: number | null = null;
  let capped = false;

  for (let round = 0; round < maxRounds; round++) {
    const timeLeft = deadlineAt - Date.now();
    if (timeLeft <= 0) {
      log({ scene: sceneId, event: "turn_timeout", round, totalTimeoutMs });
      throw new TurnTimeoutError();
    }
    const wrapUpEarly = round < maxRounds - 1 && timeLeft <= wrapUpReserveMs;
    if (wrapUpEarly) log({ scene: sceneId, event: "deadline_wrap_up", round, timeLeft });
    const forcedFinal = round === maxRounds - 1 || wrapUpEarly;
    const trace: RoundTrace = { round, llmMs: 0, chars: 0, forcedFinal, tools: [] };
    rounds.push(trace);

    const calls: PendingCall[] = [];
    let content = "";
    const llmStart = Date.now();
    const signal = AbortSignal.timeout(timeLeft);
    try {
      const stream = await o.createStream({ messages, tools: toolDefs, toolChoice: forcedFinal ? "none" : "auto", signal });
      for await (const chunk of stream) {
        if (chunk.usage) {
          usage.promptTokens += chunk.usage.prompt_tokens ?? 0;
          usage.completionTokens += chunk.usage.completion_tokens ?? 0;
          const cached =
            (chunk.usage as { prompt_tokens_details?: { cached_tokens?: number } }).prompt_tokens_details?.cached_tokens ?? 0;
          usage.cachedTokens += cached;
        }
        const delta = chunk.choices[0]?.delta;
        if (!delta) continue;
        if (delta.content) {
          if (ttftMs === null) ttftMs = Date.now() - loopStartedAt;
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
      const timedOut = signal.aborted;
      log({
        scene: sceneId,
        event: timedOut ? "turn_timeout" : "llm_error",
        round,
        ms: trace.llmMs,
        error: clip(err instanceof Error ? err.message : String(err), 300),
      });
      throw timedOut ? new TurnTimeoutError() : err;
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
      tool_calls: calls.map((c) => ({
        id: c.id,
        type: "function" as const,
        function: { name: c.name, arguments: c.args || "{}" },
      })),
    });

    // 工具安全分类调度：先顺序执行 draft，再并发执行 read，最后顺序执行 propose
    const draftCalls: PendingCall[] = [];
    const readCalls: PendingCall[] = [];
    const proposeCalls: PendingCall[] = [];
    for (const c of calls) {
      const kind = toolMap.get(c.name)?.kind ?? "read";
      if (kind === "draft") draftCalls.push(c);
      else if (kind === "propose") proposeCalls.push(c);
      else readCalls.push(c);
    }

    const byCallId = new Map<string, ToolExecOutcome<TCard>>();
    const statusFn = (msg: string) => out.status?.(msg);

    for (const c of draftCalls) {
      byCallId.set(c.id, await executeOneTool(toolMap, ctx, c, statusFn));
    }

    if (readCalls.length === 1) {
      byCallId.set(readCalls[0].id, await executeOneTool(toolMap, ctx, readCalls[0], statusFn));
    } else if (readCalls.length > 1) {
      const settled = await Promise.allSettled(readCalls.map((c) => executeOneTool(toolMap, ctx, c, statusFn)));
      settled.forEach((s, idx) => {
        const call = readCalls[idx];
        if (s.status === "fulfilled") {
          byCallId.set(call.id, s.value);
        } else {
          const rawErr = clip(s.reason instanceof Error ? s.reason.message : String(s.reason), 300);
          byCallId.set(call.id, {
            id: call.id,
            kind: "read",
            result: { error: formatToolError(s.reason) },
            trace: { name: call.name, args: clip(call.args, 300), ms: 0, ok: false, error: rawErr },
            isZodError: false,
          });
        }
      });
    }

    for (const c of proposeCalls) {
      byCallId.set(c.id, await executeOneTool(toolMap, ctx, c, statusFn));
    }

    // 按原始 tool_calls 顺序应用卡片与回填 tool 消息，保证对话轨迹确定性
    let hadZodError = false;
    for (const c of calls) {
      const outcome = byCallId.get(c.id)!;
      trace.tools.push(outcome.trace);
      toolCalls.push({
        name: outcome.trace.name,
        kind: outcome.kind,
        ms: outcome.trace.ms,
        ok: outcome.trace.ok,
        ...(outcome.trace.error ? { error: outcome.trace.error } : {}),
      });
      if (outcome.output) {
        out.apply(outcome.output);
        if (o.ledger) recordFacts(o.ledger, outcome.output.facts);
      }
      if (outcome.isZodError) hadZodError = true;
      messages.push({ role: "tool", tool_call_id: c.id, content: serializeToolResult(outcome.result) });
    }

    log({ scene: sceneId, event: "round", ...trace });
    o.onRoundComplete?.({ round, hadZodError });
  }

  if (capped) log({ scene: sceneId, event: "capped", note: "收尾轮模型仍请求调用工具，已忽略" });
  return { rounds, capped, usage, ttftMs, toolCalls };
}

/** 单体 Agent v2 大模型通道（含上下文拼装、快模型容错升档、V5a 事实核验与洁净 reset 降级） */
export async function runSceneLLMWithMeta<Ctx, TSlots extends Record<string, unknown>, TAction, TCard>(
  scene: Scene<Ctx, TSlots, TAction, TCard>,
  ctx: Ctx,
  conversationId: string,
  text: string,
  emit: Emit<TCard>,
  opts: RunLlmOptions = {},
): Promise<RunTurnResult<TCard>> {
  const startedAt = Date.now();
  const client = opts.client ?? getLlmClient();
  const maxRounds = Math.max(1, opts.maxRounds ?? scene.llm?.maxRounds ?? DEFAULT_MAX_ROUNDS);
  const maxOutputTokens = scene.llm?.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS;

  const messages: OpenAI.ChatCompletionMessageParam[] = opts.messages
    ? [...opts.messages]
    : await loadContextMessages({ scene, ctx, conversationId, currentText: text, summary: opts.summary });

  let tier: ModelTier = opts.modelTier ?? scene.selectModelTier?.(ctx, text) ?? "main";
  let activeModel = resolveModel(tier);
  let consecutiveZodErrors = 0;

  const out = new Out(emit);
  const ledger = createFactLedger();

  let loopRes: Awaited<ReturnType<typeof runToolLoop<Ctx, TCard>>>;
  try {
    loopRes = await runToolLoop({
      sceneId: scene.id,
      ctx,
      tools: scene.tools,
      messages,
      out,
      maxRounds,
      totalTimeoutMs: opts.totalTimeoutMs,
      ledger,
      createStream: ({ messages: msgs, tools, toolChoice, signal }) => {
        activeModel = resolveModel(tier);
        return client.chat.completions.create(
          {
            model: activeModel,
            messages: msgs,
            tools: tools.length ? tools : undefined,
            ...(tools.length ? { tool_choice: toolChoice } : {}),
            temperature: 0.3,
            max_tokens: maxOutputTokens,
            stream: true,
            stream_options: { include_usage: true },
            // 关闭百炼 Qwen3/3.8 系列默认深度思考，避免隐性推理 Token 放大延迟与 API 成本
            enable_thinking: false,
          } as OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming & { enable_thinking?: boolean },
          { signal },
        );
      },
      onRoundComplete: ({ hadZodError }) => {
        if (hadZodError) {
          consecutiveZodErrors += 1;
          if (tier === "fast" && consecutiveZodErrors >= FAST_MODEL_UPGRADE_ERRORS) {
            tier = "main";
          }
        } else {
          consecutiveZodErrors = 0;
        }
      },
    });
  } catch (err) {
    // 洁净降级信号：若已输出半截文字或卡片，通知前端清空本轮气泡再由外层切入降级通道
    if (out.hasStreamedContent || out.turn.cards.length > 0) {
      emit({ t: "reset" });
    }
    throw err;
  }

  const empty = !out.turn.content && !out.turn.cards.length;
  if (empty) out.say(scene.emptyReplyText);

  // 文字与卡片一致性核对：模型声称“已生成确认卡”但本轮没有卡片时，由场景确定性纠正（失败不影响主流程）
  if (scene.reconcileTurn) {
    try {
      await scene.reconcileTurn(ctx, out);
    } catch (err) {
      console.warn(`[agent:${scene.id}] reconcileTurn failed`, err);
    }
  }

  // V5a 确定性输出事实账本核验（0 Token、<1ms）：发现金额/折扣矛盾时记入 Trace 并追加校对提示
  const factCheck = verifyTurnFacts(out.turn.content, ledger);
  if (!factCheck.ok) {
    out.say(FACT_CHECK_NOTICE_TEXT);
  }

  if (loopRes.toolCalls.length) {
    out.turn.toolTrace = loopRes.toolCalls;
  }

  const toolRounds = loopRes.rounds.filter((r) => r.tools.length > 0).length;
  console.info(
    `[agent] ${JSON.stringify({
      scene: scene.id,
      event: "turn",
      model: activeModel,
      rounds: loopRes.rounds.length,
      tools: loopRes.toolCalls.map((t) => t.name),
      capped: loopRes.capped,
      empty,
      factCheckMismatch: !factCheck.ok,
      degraded: false,
      ms: Date.now() - startedAt,
    })}`,
  );

  return {
    turn: out.turn,
    meta: {
      channel: "llm",
      model: activeModel,
      toolRounds,
      toolCalls: loopRes.toolCalls,
      usage: loopRes.usage,
      ragTopScore: ledger.ragTopScore,
      factCheckMismatch: !factCheck.ok,
      ttftMs: loopRes.ttftMs,
    },
  };
}

/** 兼容旧签名：仅返回 Turn */
export async function runSceneLLM<Ctx, TSlots extends Record<string, unknown>, TAction, TCard>(
  scene: Scene<Ctx, TSlots, TAction, TCard>,
  ctx: Ctx,
  conversationId: string,
  text: string,
  emit: Emit<TCard>,
  opts: RunLlmOptions = {},
): Promise<Turn<TCard>> {
  const { turn } = await runSceneLLMWithMeta(scene, ctx, conversationId, text, emit, opts);
  return turn;
}

/** 自由文本入口（含详细 RunMeta）：前置拦截 → 0-Token 快路径 → 懒配额检查 → LLM 推理 → 洁净规则降级 */
export async function runSceneTextWithMeta<Ctx, TSlots extends Record<string, unknown>, TAction, TCard>(
  scene: Scene<Ctx, TSlots, TAction, TCard>,
  ctx: Ctx,
  conversationId: string,
  text: string,
  emit: Emit<TCard>,
  opts: RunTextOptions = {},
): Promise<RunTurnResult<TCard>> {
  const baseMeta = (channel: TraceChannel, fallbackReason?: string): RunMeta => ({
    channel,
    toolRounds: 0,
    toolCalls: [],
    usage: emptyUsage(),
    ragTopScore: null,
    factCheckMismatch: false,
    ttftMs: null,
    fallbackReason,
  });

  if (scene.interceptText) {
    const interceptedOut = new Out(emit);
    if (await scene.interceptText(ctx, text, interceptedOut)) {
      return { turn: interceptedOut.turn, meta: baseMeta("fast_path") };
    }
  }

  if (scene.tryFastPath) {
    const fastOut = new Out(emit);
    if (await scene.tryFastPath(ctx, text, fastOut)) {
      return { turn: fastOut.turn, meta: baseMeta("fast_path") };
    }
  }

  let fallbackReason: string | undefined;
  const canUseLlm = opts.client ? true : isLlmEnabled();

  if (!canUseLlm) {
    fallbackReason = "llm_mock";
  } else if (opts.consumeAiQuota && !(await opts.consumeAiQuota())) {
    fallbackReason = "daily_quota";
  } else {
    try {
      return await runSceneLLMWithMeta(scene, ctx, conversationId, text, emit, opts);
    } catch (err) {
      console.error(`[agent:${scene.id}] LLM 调用失败，降级为规则引擎`, err);
      fallbackReason = err instanceof Error ? err.message.slice(0, 120) : "llm_error";
      console.info(`[agent] ${JSON.stringify({ scene: scene.id, event: "turn", degraded: true, reason: "llm_error" })}`);
      emit({ t: "text", d: "（AI 繁忙，已切换为快捷模式）" });
    }
  }

  const out = new Out(emit);
  await scene.runFallback(ctx, text, out);
  return { turn: out.turn, meta: baseMeta("fallback", fallbackReason) };
}

/** 兼容旧签名：自由文本入口，仅返回 Turn */
export async function runSceneText<Ctx, TSlots extends Record<string, unknown>, TAction, TCard>(
  scene: Scene<Ctx, TSlots, TAction, TCard>,
  ctx: Ctx,
  conversationId: string,
  text: string,
  emit: Emit<TCard>,
  opts: RunTextOptions = {},
): Promise<Turn<TCard>> {
  const { turn } = await runSceneTextWithMeta(scene, ctx, conversationId, text, emit, opts);
  return turn;
}
