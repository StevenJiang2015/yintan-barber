import assert from "node:assert/strict";
import test from "node:test";
import type OpenAI from "openai";
import { z } from "zod";

process.env.DATABASE_URL ||= "postgresql://postgres:postgres@localhost:54329/yintan";
process.env.SESSION_SECRET ||= "test-session-secret-0123456789abcdef";
process.env.TOKEN_SECRET ||= "test-token-secret-0123456789abcdef01";
process.env.CRON_SECRET ||= "test-cron-secret";
import { chatEnvelopeSchema } from "../src/core/agent/chat";
import { runToolLoop, TurnTimeoutError, type StreamFactory, type Turn } from "../src/core/agent/runner";
import { defineTool, GENERIC_TOOL_ERROR, MAX_TOOL_RESULT_CHARS, ToolError, type ToolDef } from "../src/core/agent/tool";
import { HttpError, parseJsonBodyWithLimit } from "../src/core/http";
import { estimateCostMicroCny } from "../src/core/llm/client";
import { haircutTools } from "../src/scenes/haircut/tools";

// 离线回归：用脚本化的“假模型”回放每一轮输出，验证工具循环的调度、纠错、收尾与脱敏行为，不依赖真实 LLM 与数据库。

type Step = { text?: string; calls?: { name: string; args: unknown }[] };

function scriptedModel(steps: Step[]) {
  const requests: { toolChoice: "auto" | "none"; signal?: AbortSignal; messages: OpenAI.ChatCompletionMessageParam[] }[] = [];
  const createStream: StreamFactory = async (req) => {
    requests.push({ toolChoice: req.toolChoice, signal: req.signal, messages: structuredClone(req.messages) });
    const step = steps[Math.min(requests.length - 1, steps.length - 1)];
    const chunks: OpenAI.ChatCompletionChunk[] = [];
    if (step.text) chunks.push({ choices: [{ delta: { content: step.text } }] } as OpenAI.ChatCompletionChunk);
    (step.calls ?? []).forEach((c, index) => {
      const args = typeof c.args === "string" ? c.args : JSON.stringify(c.args);
      // 参数拆成两段下发，模拟流式分片
      chunks.push({ choices: [{ delta: { tool_calls: [{ index, id: `call_${requests.length}_${index}`, function: { name: c.name, arguments: args.slice(0, 5) } }] } }] } as OpenAI.ChatCompletionChunk);
      chunks.push({ choices: [{ delta: { tool_calls: [{ index, function: { arguments: args.slice(5) } }] } }] } as OpenAI.ChatCompletionChunk);
    });
    return (async function* () {
      yield* chunks;
    })();
  };
  return { createStream, requests };
}

type Ctx = { draft: Record<string, unknown> };

const draftTool = defineTool({
  name: "updateDraft",
  description: "记录草稿",
  kind: "read",
  schema: z.object({
    date: z.string().optional(),
    time: z.string().regex(/^\d{2}:\d{2}$/, "时间格式应为 HH:mm").optional(),
  }),
  async run(ctx: Ctx, args) {
    Object.assign(ctx.draft, args);
    return { result: { draft: ctx.draft, missing: ["date", "time"].filter((k) => !ctx.draft[k]) } };
  },
});
const boomTool = defineTool({
  name: "boom",
  description: "抛出内部异常",
  kind: "read",
  schema: z.object({}),
  async run(): Promise<{ result: unknown }> {
    throw new Error('relation "Booking" does not exist (db host 10.0.0.1)');
  },
});
const safeErrTool = defineTool({
  name: "safeErr",
  description: "抛出可透出的业务错误",
  kind: "read",
  schema: z.object({}),
  async run(): Promise<{ result: unknown }> {
    throw new ToolError("当天已约满");
  },
});
const bigTool = defineTool({
  name: "big",
  description: "返回超大结果",
  kind: "read",
  schema: z.object({}),
  async run() {
    return { result: { rows: "x".repeat(MAX_TOOL_RESULT_CHARS * 3) } };
  },
});
const cardTool = defineTool({
  name: "card",
  description: "出卡片",
  kind: "propose",
  schema: z.object({}),
  async run() {
    return { result: "ok", cards: [{ type: "demo" }] };
  },
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const slowTool = defineTool({
  name: "slow",
  description: "耗时工具",
  kind: "read",
  schema: z.object({ ms: z.number() }),
  async run(_ctx: Ctx, args) {
    await sleep(args.ms);
    return { result: "done" };
  },
});
const tools = [draftTool, boomTool, safeErrTool, bigTool, cardTool, slowTool] as unknown as readonly ToolDef<Ctx, { type: string }>[];

async function run(steps: Step[], opts: { maxRounds?: number; totalTimeoutMs?: number } = {}) {
  const model = scriptedModel(steps);
  const turn: Turn<{ type: string }> = { content: "", cards: [], suggestions: [] };
  const out = {
    turn,
    say: (t: string) => void (turn.content += t),
    apply: (o: { cards?: { type: string }[] }) => void turn.cards.push(...(o.cards ?? [])),
    suggest: () => {},
  };
  const logs: Record<string, unknown>[] = [];
  const messages: OpenAI.ChatCompletionMessageParam[] = [{ role: "system", content: "sys" }, { role: "user", content: "hi" }];
  const ctx: Ctx = { draft: {} };
  const result = await runToolLoop({ sceneId: "test", ctx, tools, messages, out, createStream: model.createStream, log: (e) => logs.push(e), ...opts });
  return { ...result, ...model, turn, messages, logs, ctx };
}

const toolMessages = (messages: OpenAI.ChatCompletionMessageParam[]) =>
  messages.filter((m) => m.role === "tool").map((m) => JSON.parse(String(m.content)) as Record<string, unknown>);

test("正常路径：先调工具、再基于结果文字收尾，工具调用只占前两轮", async () => {
  const r = await run([
    { calls: [{ name: "updateDraft", args: { date: "2026-12-18", time: "15:30" } }] },
    { text: "好的，已记下～" },
  ]);
  assert.equal(r.rounds.length, 2);
  assert.equal(r.capped, false);
  assert.equal(r.turn.content, "好的，已记下～");
  assert.deepEqual(r.ctx.draft, { date: "2026-12-18", time: "15:30" });
  assert.deepEqual(toolMessages(r.messages)[0], { draft: r.ctx.draft, missing: [] });
  assert.deepEqual(r.rounds[0].tools.map((t) => [t.name, t.ok]), [["updateDraft", true]]);
});

test("格式纠错：参数校验失败的错误回填模型，下一轮自我修正，失败调用不改变状态", async () => {
  const r = await run([
    { calls: [{ name: "updateDraft", args: { date: "2026-12-18", time: "3:30" } }] },
    { calls: [{ name: "updateDraft", args: { date: "2026-12-18", time: "15:30" } }] },
    { text: "收到" },
  ]);
  const [first, second] = toolMessages(r.messages);
  assert.match(String(first.error), /time: 时间格式应为 HH:mm/);
  assert.deepEqual(second.missing, []);
  assert.equal(r.rounds[0].tools[0].ok, false);
  assert.equal(r.ctx.draft.time, "15:30");
  assert.equal(r.turn.content, "收到");
});

test("缺槽位：工具返回 missing，模型据此追问而不是继续调工具", async () => {
  const r = await run([{ calls: [{ name: "updateDraft", args: { date: "2026-12-18" } }] }, { text: "几点方便呢？" }]);
  assert.deepEqual(toolMessages(r.messages)[0].missing, ["time"]);
  assert.equal(r.turn.content, "几点方便呢？");
});

test("轮数耗尽：最后一轮强制 tool_choice=none 收尾，且忽略仍然返回的工具调用", async () => {
  const r = await run([{ calls: [{ name: "card", args: {} }] }]);
  const last = r.requests.at(-1)!;
  assert.equal(last.toolChoice, "none");
  assert.equal(r.requests.filter((q) => q.toolChoice === "auto").length, r.requests.length - 1);
  assert.equal(r.capped, true);
  assert.equal(r.rounds.at(-1)!.forcedFinal, true);
  assert.equal(r.rounds.at(-1)!.tools.length, 0);

  const ok = await run([{ calls: [{ name: "card", args: {} }] }, { calls: [{ name: "card", args: {} }] }, { text: "请核对卡片～" }]);
  assert.equal(ok.turn.content, "请核对卡片～");
  assert.equal(ok.turn.cards.length, 2);
});

test("脱敏：非预期异常不泄露内部信息，业务 ToolError 与未知工具、坏 JSON 给出可修正提示", async () => {
  const r = await run([
    {
      calls: [
        { name: "boom", args: {} },
        { name: "safeErr", args: {} },
        { name: "nope", args: {} },
        { name: "updateDraft", args: "{bad json" },
      ],
    },
    { text: "ok" },
  ]);
  const [boom, safe, unknown, badJson] = toolMessages(r.messages);
  assert.equal(boom.error, GENERIC_TOOL_ERROR);
  assert.equal(safe.error, "当天已约满");
  assert.match(String(unknown.error), /未知工具 nope/);
  assert.match(String(badJson.error), /JSON/);
  assert.equal(JSON.stringify(r.messages).includes("10.0.0.1"), false);
  // 原始错误只进服务端日志
  assert.match(String(r.rounds[0].tools[0].error), /does not exist/);
});

test("工具结果超长时截断为预览，避免 token 失控", async () => {
  const r = await run([{ calls: [{ name: "big", args: {} }] }, { text: "ok" }]);
  const msg = r.messages.find((m) => m.role === "tool")!;
  assert.ok(String(msg.content).length < MAX_TOOL_RESULT_CHARS * 2);
  const parsed = toolMessages(r.messages)[0];
  assert.equal(parsed.truncated, true);
});

test("追踪日志：每轮记录工具名、参数、耗时与结果状态", async () => {
  const r = await run([{ calls: [{ name: "updateDraft", args: { time: "bad" } }] }, { text: "ok" }]);
  const rounds = r.logs.filter((l) => l.event === "round");
  assert.equal(rounds.length, 2);
  const tool = (rounds[0].tools as { name: string; args: string; ms: number; ok: boolean; error?: string }[])[0];
  assert.equal(tool.name, "updateDraft");
  assert.equal(tool.args, '{"time":"bad"}');
  assert.equal(typeof tool.ms, "number");
  assert.equal(tool.ok, false);
  assert.equal(typeof rounds[0].llmMs, "number");
});

test("总轮数：maxRounds 即模型请求次数上限，最后一轮强制收尾", async () => {
  const r = await run([{ calls: [{ name: "card", args: {} }] }], { maxRounds: 2 });
  assert.equal(r.requests.length, 2);
  assert.deepEqual(r.requests.map((q) => q.toolChoice), ["auto", "none"]);
  assert.equal(r.capped, true);
});

test("总时限：剩余时间不足时提前强制收尾，并给模型请求挂上中断信号", async () => {
  const r = await run([{ calls: [{ name: "slow", args: { ms: 150 } }] }, { text: "先给你结论～" }], { totalTimeoutMs: 200 });
  assert.deepEqual(r.requests.map((q) => q.toolChoice), ["auto", "none"]);
  assert.equal(r.rounds[1].forcedFinal, true);
  assert.equal(r.turn.content, "先给你结论～");
  assert.ok(r.requests.every((q) => q.signal instanceof AbortSignal));
  assert.ok(r.logs.some((l) => l.event === "deadline_wrap_up"));
});

test("总时限：工具耗尽全部时间后抛 TurnTimeoutError 交由外层降级", async () => {
  await assert.rejects(
    () => run([{ calls: [{ name: "slow", args: { ms: 150 } }] }, { text: "不会到这里" }], { totalTimeoutMs: 100 }),
    (err) => err instanceof TurnTimeoutError,
  );
});

test("总时限：模型流式输出卡住时被中断并抛 TurnTimeoutError", async () => {
  const hang: StreamFactory = async (req) =>
    (async function* () {
      await new Promise((_, reject) => req.signal!.addEventListener("abort", () => reject(new Error("aborted"))));
      yield* [] as OpenAI.ChatCompletionChunk[];
    })();
  const out = { turn: { content: "", cards: [], suggestions: [] }, say() {}, apply() {}, suggest() {} };
  // AbortSignal.timeout 的定时器不会阻止进程退出，测试里需要保活
  const keepAlive = setTimeout(() => {}, 2000);
  try {
    await assert.rejects(
      () => runToolLoop({ sceneId: "test", ctx: {}, tools: [], messages: [], out, createStream: hang, totalTimeoutMs: 60, log: () => {} }),
      (err) => err instanceof TurnTimeoutError,
    );
  } finally {
    clearTimeout(keepAlive);
  }
});

test("理发工具：会写草稿的 searchStyles / checkAvailability 为 draft，价格类工具登记价格事实", () => {
  const kind = (n: string) => haircutTools.find((t) => t.name === n)!.kind;
  assert.equal(kind("searchStyles"), "draft");
  assert.equal(kind("checkAvailability"), "draft");
  assert.equal(kind("getShopInfo"), "read");
  assert.equal(kind("prepareBooking"), "propose");
});

test("对话入口安全：拦截非 JSON 文件上传、超限请求体（含无 Content-Length 流）、未知字段及超量 scope 键", async () => {
  const multipart = new Request("http://localhost/api/chat", {
    method: "POST",
    headers: { "content-type": "multipart/form-data; boundary=---abc" },
    body: "---abc",
  });
  await assert.rejects(
    () => parseJsonBodyWithLimit(multipart, chatEnvelopeSchema, 16 * 1024),
    (err) => err instanceof HttpError && err.status === 415,
  );

  const oversized = new Request("http://localhost/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json", "content-length": String(20 * 1024) },
    body: JSON.stringify({ text: "hi" }),
  });
  await assert.rejects(
    () => parseJsonBodyWithLimit(oversized, chatEnvelopeSchema, 16 * 1024),
    (err) => err instanceof HttpError && err.status === 413,
  );

  const streamedBig = new Request("http://localhost/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: "a".repeat(500) }),
  });
  await assert.rejects(
    () => parseJsonBodyWithLimit(streamedBig, chatEnvelopeSchema, 128),
    (err) => err instanceof HttpError && err.status === 413,
  );

  const extraField = new Request("http://localhost/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: "你好", file: "base64..." }),
  });
  await assert.rejects(
    () => parseJsonBodyWithLimit(extraField, chatEnvelopeSchema, 16 * 1024),
    (err) => err instanceof HttpError && err.status === 400,
  );

  const tooManyScopeKeys = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`k${i}`, "v"]));
  const badScope = new Request("http://localhost/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: "你好", scope: tooManyScopeKeys }),
  });
  await assert.rejects(
    () => parseJsonBodyWithLimit(badScope, chatEnvelopeSchema, 16 * 1024),
    (err) => err instanceof HttpError && err.status === 400,
  );

  const ok = new Request("http://localhost/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify({ scene: "rental", scope: { p: "provider-1" }, text: "推荐两居" }),
  });
  const parsed = await parseJsonBodyWithLimit(ok, chatEnvelopeSchema, 16 * 1024);
  assert.equal(parsed.text, "推荐两居");
});

test("成本估算：兼容带版本号的百炼模型名（如 qwen3.8-flash）", () => {
  const usage = { promptTokens: 1000, cachedTokens: 200, completionTokens: 100 };
  assert.equal(
    estimateCostMicroCny("qwen3.8-flash", usage),
    estimateCostMicroCny("qwen-flash", usage),
  );
  assert.equal(
    estimateCostMicroCny("qwen3-turbo", usage),
    estimateCostMicroCny("qwen-turbo", usage),
  );
  assert.equal(
    estimateCostMicroCny("qwen3-max", usage),
    estimateCostMicroCny("qwen-max", usage),
  );
  assert.ok(estimateCostMicroCny("qwen3.8-flash", usage) < estimateCostMicroCny("qwen-plus", usage));
});
