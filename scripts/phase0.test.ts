import "dotenv/config";
import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";

process.env.DATABASE_URL ||= "postgresql://postgres:postgres@localhost:54329/yintan";
process.env.SESSION_SECRET ||= "test-session-secret-0123456789abcdef";
process.env.TOKEN_SECRET ||= "test-token-secret-0123456789abcdef01";
process.env.CRON_SECRET ||= "test-cron-secret";
process.env.LLM_MODE = "mock";

import { assembleContextMessages } from "../src/core/agent/context";
import { runSceneLLMWithMeta, runSceneTextWithMeta, type LlmChatClient } from "../src/core/agent/runner";
import { defineTool } from "../src/core/agent/tool";
import { createFactLedger, FACT_CHECK_NOTICE_TEXT, parseDiscountRate, recordFacts, verifyTurnFacts } from "../src/core/agent/verify";
import type { StreamEvent } from "../src/core/cards";
import { getConversation, saveSlots } from "../src/core/conversation";
import { db } from "../src/core/db";
import { estimateCostMicroCny, resolveModel } from "../src/core/llm";
import { imagePresetUrl, videoPosterUrl, videoUrl } from "../src/core/media";
import { evaluateProviderAccess } from "../src/core/provider";
import { consumeQuota, purgeExpiredQuotas } from "../src/core/quota";
import { hashContent, ingestKnowledgeDoc, rankChunks, searchKnowledge, splitMarkdown, type IndexedChunk } from "../src/core/rag";
import { defineScene } from "../src/core/scene";

function mockStream(chunks: Record<string, unknown>[], failAfterIndex?: number) {
  return {
    async *[Symbol.asyncIterator]() {
      for (let i = 0; i < chunks.length; i++) {
        if (failAfterIndex !== undefined && i === failAfterIndex) {
          throw new Error("simulated stream drop");
        }
        yield chunks[i];
      }
    },
  };
}

test("core/rag：Markdown 切片<=300字、RRF 混合检索、mock 纯 Bigram 降级与 V4a 门控", () => {
  const md = [
    "# 银滩片区居住指南",
    "## 冬季集中供暖",
    "银滩中部与西部核心小区普遍接入市政集中供暖，如海景花园与阳光海岸，冬季室内温度稳定在 22 度左右，适合带老人过冬。",
    "## 交通与买菜",
    "早市步行 5 分钟可达，周边有社区医院与公交站点。",
  ].join("\n");

  const chunks = splitMarkdown(md, 120);
  assert.ok(chunks.length >= 2);
  assert.ok(chunks.every((c) => c.content.length <= 120));
  assert.equal(hashContent(md), hashContent(md));

  const candidates: IndexedChunk[] = [
    {
      id: "c1",
      docId: "d1",
      docTitle: "银滩过冬供暖攻略",
      docSlug: "yintan-heating",
      cityId: "yintan",
      districtId: "west",
      communityId: "comm-1",
      heading: "冬季集中供暖",
      content: "海景花园小区接入市政集中供暖，电梯两居适合带老人过冬。",
      tags: ["供暖", "过冬", "电梯"],
      embedding: [0.95, 0.05, 0.0],
    },
    {
      id: "c2",
      docId: "d2",
      docTitle: "银滩海滨浴场游玩",
      docSlug: "yintan-beach",
      cityId: "yintan",
      districtId: "east",
      communityId: "comm-2",
      heading: "夏季冲浪",
      content: "夏季海边帆船与赶海攻略，主打水上娱乐项目。",
      tags: ["海滩", "冲浪"],
      embedding: [0.05, 0.95, 0.0],
    },
  ];

  // 1. 混合检索（向量 + Bigram RRF）
  const hybrid = rankChunks({
    query: "冬天带老人住哪个小区有集中供暖",
    queryEmbedding: [0.98, 0.02, 0.0],
    candidates,
    topK: 2,
  });
  assert.equal(hybrid.mode, "hybrid");
  assert.equal(hybrid.grounded, true);
  assert.equal(hybrid.hits[0]?.id, "c1");

  // 2. mock 无向量降级（纯中文 Bigram）
  const lexical = rankChunks({
    query: "集中供暖 过冬 电梯",
    queryEmbedding: [],
    candidates,
    topK: 2,
  });
  assert.equal(lexical.mode, "lexical");
  assert.equal(lexical.grounded, true);
  assert.equal(lexical.hits[0]?.id, "c1");

  // 3. V4a 门控：无关查询必须返回 grounded=false
  const ungrounded = rankChunks({
    query: "东京迪士尼门票怎么买",
    queryEmbedding: [],
    candidates,
    minScore: 0.22,
  });
  assert.equal(ungrounded.grounded, false);
});

test("core/agent/verify：V5a 输出侧确定性事实账本核验（容差放行 + 矛盾拦截）", () => {
  assert.equal(parseDiscountRate("7.2折"), 0.72);
  assert.equal(parseDiscountRate("85折"), 0.85);
  assert.equal(parseDiscountRate("九折"), 0.9);

  const ledger = createFactLedger();
  recordFacts(ledger, {
    amountsCents: [432000, 14400],
    discountLabels: ["7.2折"],
    ragTopScore: 0.86,
  });

  // 一致或允许 ±1 元四舍五入容差 → 放行
  const okRes = verifyTurnFacts("住 30 天折后总价 ¥4,320，享受 7.2 折，折合每天约 144元。", ledger);
  assert.equal(okRes.ok, true);
  assert.equal(okRes.mismatches.length, 0);

  // 编造错误总价与折扣 → 精准捕获
  const badRes = verifyTurnFacts("这套特价只要 ¥3,800，直接给您打 5 折！", ledger);
  assert.equal(badRes.ok, false);
  assert.equal(badRes.mismatches.length, 2);
  assert.equal(badRes.mismatches[0]?.kind, "amount");
  assert.equal(badRes.mismatches[1]?.kind, "discount");

  // 无账本事实时跳过（零误报）
  assert.equal(verifyTurnFacts("大概 300 元左右", createFactLedger()).ok, true);
});

test("core/agent/context：静态前缀置顶 + 摘要居中 + 尾部动态拼装 + 历史预算裁剪", () => {
  const scene = defineScene<{ slots: Record<string, unknown> }, Record<string, unknown>, never, { type: string }>({
    id: "demo",
    name: "演示",
    actionSchema: z.never(),
    tools: [],
    fallbackSuggestions: [],
    emptyReplyText: "ok",
    loadContext: async (_u, slots) => ({ slots }),
    userMessageForAction: async () => ({}),
    systemPrompt: () => "LEGACY",
    buildPromptParts: () => ({ staticPrefix: "STATIC_RULES", dynamicTail: "DYNAMIC_STAGE" }),
    formatCardForLLM: (c) => `[${c.type}]`,
    runAction: async () => {},
    runFallback: async () => {},
  });

  const msgs = assembleContextMessages({
    scene,
    ctx: { slots: {} },
    summary: "用户偏好电梯两居",
    historyAsc: [
      { role: "user", content: "A".repeat(80), cards: null },
      { role: "assistant", content: "B".repeat(80), cards: null },
      { role: "user", content: "最新问题", cards: null },
    ],
    currentText: "最新问题",
    historyCharsBudget: 100,
  });

  assert.equal(msgs[0].role, "system");
  const sys = String(msgs[0].content);
  assert.ok(sys.startsWith("STATIC_RULES"));
  assert.ok(sys.includes("用户偏好电梯两居"));
  assert.ok(sys.endsWith("DYNAMIC_STAGE"));
  // 超预算裁剪最旧消息，保留最新消息
  assert.equal(msgs.length, 3);
  assert.equal(msgs[1].content, "B".repeat(80));
  assert.equal(msgs[2].content, "最新问题");
});

test("core/agent/runner v2：draft 顺序 + read 并发、终轮 tool_choice=none、快模型升档与 V5a 追加提示", async () => {
  const order: string[] = [];
  let concurrentReadActive = 0;
  let maxConcurrentRead = 0;

  type Ctx = { slots: { note?: string } };
  const draftTool = defineTool({
    name: "saveDraft",
    description: "写草稿",
    kind: "draft",
    schema: z.object({ note: z.string().min(2) }),
    async run(ctx: Ctx, args) {
      order.push("draft");
      ctx.slots.note = args.note;
      return { result: { saved: args.note } };
    },
  });
  const readA = defineTool({
    name: "readA",
    description: "只读A",
    kind: "read",
    schema: z.object({}),
    async run(_ctx: Ctx, _args, runtime) {
      runtime?.status?.("正在查询资料A...");
      order.push("readA:start");
      concurrentReadActive++;
      maxConcurrentRead = Math.max(maxConcurrentRead, concurrentReadActive);
      await new Promise((r) => setTimeout(r, 30));
      concurrentReadActive--;
      return { result: { price: 4320 }, facts: { amountsCents: [432000], discountLabels: ["7.2折"] } };
    },
  });
  const readB = defineTool({
    name: "readB",
    description: "只读B",
    kind: "read",
    schema: z.object({}),
    async run() {
      order.push("readB:start");
      concurrentReadActive++;
      maxConcurrentRead = Math.max(maxConcurrentRead, concurrentReadActive);
      await new Promise((r) => setTimeout(r, 30));
      concurrentReadActive--;
      return { result: { ok: true } };
    },
  });

  const testScene = defineScene<Ctx, { note?: string }, never, { type: "notice"; level: "info"; text: string }>({
    id: "v2-test",
    name: "V2 测试",
    actionSchema: z.never(),
    tools: [draftTool, readA, readB],
    fallbackSuggestions: ["重试"],
    emptyReplyText: "空回复",
    loadContext: async (_u, slots) => ({ slots }),
    userMessageForAction: async () => ({}),
    systemPrompt: () => "sys",
    formatCardForLLM: () => "",
    runAction: async () => {},
    runFallback: async (_ctx, _text, out) => {
      out.say("降级成功");
    },
  });

  const capturedReqs: { model: string; tool_choice?: unknown }[] = [];
  let callIndex = 0;
  const fakeClient: LlmChatClient = {
    chat: {
      completions: {
        async create(req: { model: string; tool_choice?: unknown }) {
          capturedReqs.push({ model: req.model, tool_choice: req.tool_choice });
          callIndex++;
          if (callIndex === 1) {
            // 故意把 readA/readB 排在 draft 前，验证调度器依然先跑 draft 再并发 read
            return mockStream([
              {
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        { index: 0, id: "c1", function: { name: "readA", arguments: "{}" } },
                        { index: 1, id: "c2", function: { name: "saveDraft", arguments: JSON.stringify({ note: "靠海" }) } },
                        { index: 2, id: "c3", function: { name: "readB", arguments: "{}" } },
                      ],
                    },
                  },
                ],
              },
            ]);
          }
          // 第 2 轮（同时也是 maxRounds=2 的终轮），返回含错误价格的文本触发 V5a
          return mockStream([
            { choices: [{ delta: { content: "算好了，只需 ¥3,800！" } }] },
            {
              choices: [],
              usage: { prompt_tokens: 1000, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 600 } },
            },
          ]);
        },
      },
    },
  } as unknown as LlmChatClient;

  const events: StreamEvent[] = [];
  const ctx: Ctx = { slots: {} };
  const res = await runSceneLLMWithMeta(testScene, ctx, "conv-test", "查一下", (e) => events.push(e), {
    client: fakeClient,
    messages: [{ role: "user", content: "查一下" }],
    maxRounds: 2,
  });

  assert.equal(order[0], "draft", "draft 工具必须先于 read 执行");
  assert.equal(maxConcurrentRead, 2, "多个 read 工具应并发执行");
  assert.equal(capturedReqs[1]?.tool_choice, "none", "终轮必须强制 tool_choice=none");
  assert.ok(events.some((e) => e.t === "status" && e.d === "正在查询资料A..."));
  assert.equal(res.meta.factCheckMismatch, true);
  assert.ok(res.turn.content.endsWith(FACT_CHECK_NOTICE_TEXT));
  assert.equal(res.meta.usage.cachedTokens, 600);

  // 验证快模型连续 2 次 Zod 错自动升档主模型
  const upgradeModels: string[] = [];
  let badRound = 0;
  const upgradeClient: LlmChatClient = {
    chat: {
      completions: {
        async create(req: { model: string }) {
          upgradeModels.push(req.model);
          badRound++;
          if (badRound <= 2) {
            return mockStream([
              {
                choices: [
                  {
                    delta: {
                      tool_calls: [{ index: 0, id: `bad-${badRound}`, function: { name: "saveDraft", arguments: JSON.stringify({ note: "x" }) } }],
                    },
                  },
                ],
              },
            ]);
          }
          return mockStream([{ choices: [{ delta: { content: "升档后回复成功" } }] }]);
        },
      },
    },
  } as unknown as LlmChatClient;

  const resUpgrade = await runSceneLLMWithMeta(testScene, { slots: {} }, "conv-up", "试试", () => {}, {
    client: upgradeClient,
    messages: [{ role: "user", content: "试试" }],
    modelTier: "fast",
    maxRounds: 4,
  });
  const fastModel = resolveModel("fast");
  const mainModel = resolveModel("main");
  assert.equal(upgradeModels[0], fastModel);
  assert.equal(upgradeModels[1], fastModel);
  assert.equal(upgradeModels[2], mainModel, "连续 2 次 Zod 错后应自动升档至主模型");
  assert.equal(resUpgrade.meta.model, mainModel);

  // 验证流式半途中断发射 reset 事件并洁净降级
  const dropEvents: StreamEvent[] = [];
  const dropClient: LlmChatClient = {
    chat: {
      completions: {
        async create() {
          return mockStream([{ choices: [{ delta: { content: "半截文字" } }] }, { choices: [] }], 1);
        },
      },
    },
  } as unknown as LlmChatClient;

  const dropRes = await runSceneTextWithMeta(testScene, { slots: {} }, "conv-drop", "测试降级", (e) => dropEvents.push(e), {
    client: dropClient,
    messages: [{ role: "user", content: "测试降级" }],
  });
  assert.ok(dropEvents.some((e) => e.t === "reset"), "流式中断后必须发射 reset 清空半截气泡");
  assert.equal(dropRes.meta.channel, "fallback");
  assert.equal(dropRes.turn.content, "降级成功");

  // 验证日 AI 配额仅在真正调用 LLM 时扣减（0-Token 快路径与 mock 模式均不扣减）
  let quotaHits = 0;
  const fastScene = defineScene<Ctx, { note?: string }, never, { type: "notice"; level: "info"; text: string }>({
    ...testScene,
    id: "v2-fast-test",
    async tryFastPath(_ctx, t, out) {
      if (t === "快捷指令") {
        out.say("快路径直出");
        return true;
      }
      return false;
    },
  });

  const fastRes = await runSceneTextWithMeta(fastScene, { slots: {} }, "conv-fast", "快捷指令", () => {}, {
    client: fakeClient,
    consumeAiQuota: async () => {
      quotaHits++;
      return true;
    },
  });
  assert.equal(fastRes.meta.channel, "fast_path");
  assert.equal(quotaHits, 0, "0-Token 快路径绝不应消耗日 AI 配额");

  const prevMode = process.env.LLM_MODE;
  process.env.LLM_MODE = "mock";
  try {
    const mockRes = await runSceneTextWithMeta(fastScene, { slots: {} }, "conv-mock", "普通对话", () => {}, {
      consumeAiQuota: async () => {
        quotaHits++;
        return true;
      },
    });
    assert.equal(mockRes.meta.fallbackReason, "llm_mock");
    assert.equal(quotaHits, 0, "mock 模式绝不应消耗日 AI 配额");
  } finally {
    process.env.LLM_MODE = prevMode;
  }

  const quotaBlockedRes = await runSceneTextWithMeta(fastScene, { slots: {} }, "conv-quota", "普通对话", () => {}, {
    client: fakeClient,
    consumeAiQuota: async () => {
      quotaHits++;
      return false;
    },
  });
  assert.equal(quotaHits, 1, "进入真实 LLM 前应扣减 1 次配额");
  assert.equal(quotaBlockedRes.meta.channel, "fallback");
  assert.equal(quotaBlockedRes.meta.fallbackReason, "daily_quota");
});

test("core/provider、core/media 与 core/llm 成本估算纯函数校验", () => {
  assert.equal(evaluateProviderAccess({ providerStatus: "SUSPENDED", membership: { active: true, role: "OWNER" } }).ok, false);
  assert.equal(evaluateProviderAccess({ providerStatus: "ACTIVE", membership: { active: true, role: "STAFF" }, allowedRoles: ["OWNER"] }).ok, false);
  assert.equal(evaluateProviderAccess({ providerStatus: "ACTIVE", membership: { active: true, role: "OWNER" }, allowedRoles: ["OWNER"] }).ok, true);

  const prevImageBase = process.env.IMAGE_BASE_URL;
  const prevMediaBase = process.env.MEDIA_BASE_URL;
  delete process.env.IMAGE_BASE_URL;
  delete process.env.MEDIA_BASE_URL;
  try {
    assert.ok(imagePresetUrl("rooms/a.jpg", "thumb").includes("w=360"));
    assert.equal(videoUrl("https://cdn.example.com/demo.mp4"), "https://cdn.example.com/demo.mp4");
    assert.ok(videoPosterUrl(null, "rooms/a.jpg", "阳台").includes("w=360"));
  } finally {
    if (prevImageBase === undefined) delete process.env.IMAGE_BASE_URL;
    else process.env.IMAGE_BASE_URL = prevImageBase;
    if (prevMediaBase === undefined) delete process.env.MEDIA_BASE_URL;
    else process.env.MEDIA_BASE_URL = prevMediaBase;
  }

  const micro = estimateCostMicroCny("qwen-plus", { promptTokens: 1000, cachedTokens: 500, completionTokens: 100 });
  // (500 * 0.8 + 500 * 0.16 + 100 * 2.0) = 400 + 80 + 200 = 680 microCNY
  assert.equal(micro, 680);
});

test("PostgreSQL 集成验证：QuotaCounter 原子计数、Conversation.scopeKey 隔离与 RAG 增量入库检索", async () => {
  // 1. QuotaCounter 原子递增与超限拦截
  const qKey = `test:quota:${Date.now()}`;
  const r1 = await consumeQuota(qKey, 2, 60_000);
  const r2 = await consumeQuota(qKey, 2, 60_000);
  const r3 = await consumeQuota(qKey, 2, 60_000);
  assert.equal(r1.allowed, true);
  assert.equal(r2.allowed, true);
  assert.equal(r3.allowed, false);
  assert.equal(r3.count, 3);
  await db.quotaCounter.delete({ where: { key: qKey } });
  await purgeExpiredQuotas();

  // 2. Conversation.scopeKey 严格隔离不同商户私域态草稿
  const u = await db.user.create({ data: { nickname: "phase0-test-user" } });
  try {
    const convA = await getConversation(u.id, "rental", db, "provider:p1");
    const convB = await getConversation(u.id, "rental", db, "provider:p2");
    assert.notEqual(convA.id, convB.id);
    await saveSlots(convA.id, { mode: "rent" });
    await saveSlots(convB.id, { mode: "buy" });
    const reloadedA = await getConversation(u.id, "rental", db, "provider:p1");
    const reloadedB = await getConversation(u.id, "rental", db, "provider:p2");
    assert.deepEqual(reloadedA.slots, { mode: "rent" });
    assert.deepEqual(reloadedB.slots, { mode: "buy" });
  } finally {
    await db.conversation.deleteMany({ where: { userId: u.id } });
    await db.user.delete({ where: { id: u.id } });
  }

  // 3. KnowledgeDoc + KnowledgeChunk 幂等增量入库 + mock 纯词法检索
  const prevMode = process.env.LLM_MODE;
  process.env.LLM_MODE = "mock";
  const slug = `phase0-rag-${Date.now()}`;
  try {
    const first = await ingestKnowledgeDoc({
      sceneId: "phase0-test",
      slug,
      title: "银滩西区过冬攻略",
      cityId: "yintan",
      districtId: "west",
      content: "## 集中供暖\n银滩西区海景花园有市政集中供暖，步行 5 分钟到早市。",
      tags: ["供暖", "早市"],
    });
    assert.equal(first.skipped, false);
    assert.ok(first.chunkCount >= 1);

    const second = await ingestKnowledgeDoc({
      sceneId: "phase0-test",
      slug,
      title: "银滩西区过冬攻略",
      cityId: "yintan",
      districtId: "west",
      content: "## 集中供暖\n银滩西区海景花园有市政集中供暖，步行 5 分钟到早市。",
      tags: ["供暖", "早市"],
    });
    assert.equal(second.skipped, true, "mock 模式下未修改文档应命中 sha256 幂等跳过");

    // 切换至可用向量器时：即使 contentHash 未变，旧切片向量为空也必须自动补算
    let embedCalls = 0;
    const mockEmbedder = async (texts: readonly string[]) => {
      embedCalls += 1;
      return texts.map(() => [0.6, 0.8]);
    };
    const backfilled = await ingestKnowledgeDoc({
      sceneId: "phase0-test",
      slug,
      title: "银滩西区过冬攻略",
      cityId: "yintan",
      districtId: "west",
      content: "## 集中供暖\n银滩西区海景花园有市政集中供暖，步行 5 分钟到早市。",
      tags: ["供暖", "早市"],
      embedder: mockEmbedder,
    });
    assert.equal(backfilled.skipped, false, "旧切片向量为空时必须自动补算");
    assert.equal(backfilled.backfilled, true);
    assert.equal(embedCalls, 1);

    // 向量非空且未改内容时应再次命中幂等跳过
    const afterBackfill = await ingestKnowledgeDoc({
      sceneId: "phase0-test",
      slug,
      title: "银滩西区过冬攻略",
      cityId: "yintan",
      districtId: "west",
      content: "## 集中供暖\n银滩西区海景花园有市政集中供暖，步行 5 分钟到早市。",
      tags: ["供暖", "早市"],
      embedder: mockEmbedder,
    });
    assert.equal(afterBackfill.skipped, true, "向量已非空且内容未变时应跳过");
    assert.equal(embedCalls, 1);

    // 传入 force=true 时必须强制重算
    const forced = await ingestKnowledgeDoc({
      sceneId: "phase0-test",
      slug,
      title: "银滩西区过冬攻略",
      cityId: "yintan",
      districtId: "west",
      content: "## 集中供暖\n银滩西区海景花园有市政集中供暖，步行 5 分钟到早市。",
      tags: ["供暖", "早市"],
      force: true,
      embedder: mockEmbedder,
    });
    assert.equal(forced.skipped, false, "force=true 应强制重新切分并生成向量");
    assert.equal(forced.backfilled, false);
    assert.equal(embedCalls, 2);

    const found = await searchKnowledge("海景花园有集中供暖和早市吗", {
      sceneId: "phase0-test",
      cityId: "yintan",
    });
    assert.equal(found.grounded, true);
    assert.equal(found.hits[0]?.slug, slug);

    // 跨城市 Metadata 强过滤必须返回 0 条
    const otherCity = await searchKnowledge("海景花园有集中供暖", {
      sceneId: "phase0-test",
      cityId: "qingdao",
    });
    assert.equal(otherCity.grounded, false);
    assert.equal(otherCity.hits.length, 0);
  } finally {
    process.env.LLM_MODE = prevMode;
    await db.knowledgeDoc.deleteMany({ where: { sceneId: "phase0-test", slug } });
  }
});
