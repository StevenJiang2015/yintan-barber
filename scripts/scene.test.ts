import "dotenv/config";
import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";

process.env.DATABASE_URL ||= "postgresql://postgres:postgres@localhost:54329/yintan";
process.env.SESSION_SECRET ||= "test-session-secret-0123456789abcdef";
process.env.TOKEN_SECRET ||= "test-token-secret-0123456789abcdef01";
process.env.CRON_SECRET ||= "test-cron-secret";
import { parseTime } from "../src/core/agent/parse";
import { runSceneAction, runSceneText } from "../src/core/agent/runner";
import { defineTool, formatToolError, toOpenAITools, type ToolKind } from "../src/core/agent/tool";
import { HttpError } from "../src/core/http";
import { buildJobHandlers } from "../src/core/jobs";
import { defineScene } from "../src/core/scene";
import { runWorkflowTransition, type WorkflowSpec } from "../src/core/workflow";
import { signToken, verifyToken } from "../src/core/tokens";
import { jobHandlers, resolveSceneId, sceneIds, withScene } from "../src/scenes";
import { haircutScene } from "../src/scenes/haircut";
import { HAIRCUT_TIME_OPTIONS } from "../src/scenes/haircut/fallback";
import { HAIRCUT_JOBS } from "../src/scenes/haircut/domain/jobs";
import { evaluateBookingMerchantAccess } from "../src/scenes/haircut/domain/merchant";
import {
  signMerchantLink,
  signProposal,
  signShopBind,
  verifyMerchantLink,
  verifyProposal,
  verifyShopBind,
} from "../src/scenes/haircut/domain/tokens";

test("defineTool 单一 Zod 定义自动导出 OpenAI JSON Schema 并保持强校验", async () => {
  const defs = toOpenAITools(haircutScene.tools);
  assert.equal(defs.length, 7);

  for (const def of defs) {
    assert.equal(def.type, "function");
    assert.equal("$schema" in (def.function.parameters ?? {}), false, `${def.function.name} 不应包含 $schema`);
  }

  const checkAvail = defs.find((d) => d.function.name === "checkAvailability")!;
  assert.deepEqual(checkAvail.function.parameters?.required, ["date"]);

  const draftDef = defs.find((d) => d.function.name === "updateBookingDraft")!;
  const props = draftDef.function.parameters?.properties as Record<string, Record<string, unknown>>;
  assert.equal(props.time.pattern, "^\\d{2}:\\d{2}$");
  assert.equal(props.people.minimum, 1);
  assert.equal(props.people.maximum, 10);

  // 验证模型常见的可选参数传 null 场景不会报错，且非法格式会被同一套 schema 拦截
  const echoed = defineTool({
    name: "echoSlot",
    description: "测试工具",
    kind: "read",
    schema: z.object({
      gender: z.enum(["male", "female"]).optional(),
      time: z.string().regex(/^\d{2}:\d{2}$/).optional(),
    }),
    async run(_ctx: object, args) {
      return { result: args };
    },
  });

  const okRes = await echoed.execute({}, { gender: null, time: "14:30" });
  assert.deepEqual(okRes.result, { time: "14:30" });

  await assert.rejects(
    () => echoed.execute({}, { time: "2:30pm" }),
    (err) => formatToolError(err).includes("time:"),
  );
});

test("defineTool 与 defineScene 强制守卫工具安全边界与唯一名称", () => {
  assert.throws(
    () =>
      defineTool({
        name: "dangerousWrite",
        description: "不允许存在的写操作工具",
        kind: "write" as ToolKind,
        schema: z.object({}),
        async run() {
          return { result: null };
        },
      }),
    /只允许 read、draft 或 propose/,
  );

  const dup = defineTool({
    name: "ping",
    description: "重复工具",
    kind: "read",
    schema: z.object({}),
    async run() {
      return { result: "pong" };
    },
  });

  assert.throws(() => toOpenAITools([dup, dup]), /重复的工具名称: ping/);
});

test("通用 Scene 运行时与 Workflow 状态机可独立承载全新业务场景（零理发耦合）", async () => {
  process.env.LLM_MODE = "mock";

  type CleaningCtx = { slots: { rooms?: number } };
  type CleaningCard = { type: "quote"; price: number };
  type CleaningAction = { type: "quick_quote"; rooms: number };

  const quoteTool = defineTool({
    name: "calcQuote",
    description: "按房间数计算保洁报价",
    kind: "propose",
    schema: z.object({ rooms: z.number().int().min(1).max(6) }),
    async run(ctx: CleaningCtx, args): Promise<{ result: unknown; cards: CleaningCard[] }> {
      ctx.slots.rooms = args.rooms;
      const price = args.rooms * 80;
      return { result: { price }, cards: [{ type: "quote", price }] };
    },
  });

  const cleaningScene = defineScene<CleaningCtx, { rooms?: number }, CleaningAction, CleaningCard>({
    id: "cleaning",
    name: "上门保洁",
    actionSchema: z.object({ type: z.literal("quick_quote"), rooms: z.number().int().min(1) }),
    tools: [quoteTool],
    fallbackSuggestions: ["日常保洁", "擦玻璃"],
    emptyReplyText: "请问需要几居室保洁？",
    async loadContext(_user, slots) {
      return { slots };
    },
    async userMessageForAction(action) {
      return { content: `${action.rooms}居室报价` };
    },
    systemPrompt: () => "你是银滩保洁助手",
    formatCardForLLM: (c) => `[保洁报价 ¥${c.price}]`,
    async runAction(ctx, action, out) {
      out.apply(await quoteTool.execute(ctx, { rooms: action.rooms }));
      out.say("报价已生成");
    },
    async runFallback(_ctx, text, out) {
      out.say(`收到保洁需求：${text}`);
      out.suggest(["2居室", "3居室"]);
    },
  });

  const ctx: CleaningCtx = { slots: {} };
  const actionTurn = await runSceneAction(cleaningScene, ctx, { type: "quick_quote", rooms: 3 }, () => {});
  assert.equal(ctx.slots.rooms, 3);
  assert.deepEqual(actionTurn.cards, [{ type: "quote", price: 240 }]);
  assert.equal(actionTurn.content, "报价已生成");

  const textTurn = await runSceneText(cleaningScene, ctx, "conv-1", "周末大扫除", () => {});
  assert.equal(textTurn.content, "收到保洁需求：周末大扫除");
  assert.deepEqual(textTurn.suggestions, ["2居室", "3居室"]);

  // 验证通用状态机：权限拦截、非法状态拦截、正常流转与副作用
  type OrderStatus = "NEW" | "ASSIGNED" | "DONE";
  const effectsLog: string[] = [];
  const cleaningWorkflow: WorkflowSpec<OrderStatus, "assign" | "finish", { id: string; status: OrderStatus }, null, undefined> = {
    rules: {
      assign: { from: ["NEW"], to: "ASSIGNED", actors: ["merchant"] },
      finish: { from: ["ASSIGNED"], to: "DONE", actors: ["merchant"] },
    },
    async effects(_tx, action, entity) {
      effectsLog.push(`${action}:${entity.status}`);
    },
  };

  let state: OrderStatus = "NEW";
  await assert.rejects(
    () =>
      runWorkflowTransition(cleaningWorkflow, {
        action: "assign",
        actor: "user",
        opts: undefined,
        inTransaction: async (fn) => fn(null),
        lockAndLoad: async () => ({ id: "o1", status: state }),
        persist: async (_tx, _from, to) => ({ id: "o1", status: (state = to) }),
      }),
    (err) => err instanceof HttpError && err.status === 403,
  );

  const assigned = await runWorkflowTransition(cleaningWorkflow, {
    action: "assign",
    actor: "merchant",
    opts: undefined,
    inTransaction: async (fn) => fn(null),
    lockAndLoad: async () => ({ id: "o1", status: state }),
    persist: async (_tx, _from, to) => ({ id: "o1", status: (state = to) }),
  });
  assert.equal(assigned.status, "ASSIGNED");
  assert.deepEqual(effectsLog, ["assign:ASSIGNED"]);
});

import { RENTAL_JOBS } from "../src/scenes/rental/domain/handlers";

test("场景注册表：按 id 取场景、未知场景报 400、任务处理器带场景前缀且与场景任务名一致", () => {
  assert.deepEqual(sceneIds(), ["haircut", "rental"]);
  assert.equal(resolveSceneId(undefined), "haircut");
  assert.equal(withScene("haircut", (scene) => scene.name), "理发预约");
  assert.equal(withScene("rental", (scene) => scene.name), "二手房选房与找房");
  assert.throws(() => resolveSceneId("cleaning"), (err) => err instanceof HttpError && err.status === 400);

  const expectedJobs = [
    ...HAIRCUT_JOBS.map((n) => `haircut.${n}`),
    ...RENTAL_JOBS.map((n) => `rental.${n}`),
  ].sort();
  assert.deepEqual(Object.keys(jobHandlers).sort(), expectedJobs);

  const noop = async () => {};
  const merged = buildJobHandlers([
    { id: "a", jobHandlers: { notify: noop } },
    { id: "b", jobHandlers: { notify: noop } },
  ]);
  assert.deepEqual(Object.keys(merged).sort(), ["a.notify", "b.notify"]);
  assert.throws(
    () => buildJobHandlers([{ id: "a", jobHandlers: { x: noop } }, { id: "a", jobHandlers: { x: noop } }]),
    /重复的任务类型: a.x/,
  );
});

test("通用令牌：用途不匹配时校验失败（防止不同用途的令牌混用）", async () => {
  const t = await signToken("merchant", { bid: "b1" }, "5m");
  assert.deepEqual((await verifyToken<{ bid: string }>(t, "merchant"))?.bid, "b1");
  assert.equal(await verifyToken(t, "bind"), null);
  assert.equal(await verifyToken("not-a-token", "merchant"), null);
});

test("时间解析：核心默认不推断上下午，场景通过参数决定（理发店“3点”→15:00）", () => {
  assert.equal(parseTime("3点"), "03:00");
  assert.equal(parseTime("3点", HAIRCUT_TIME_OPTIONS), "15:00");
  assert.equal(parseTime("上午10点", HAIRCUT_TIME_OPTIONS), "10:00");
  assert.equal(parseTime("下午三点半"), "15:30");
  assert.equal(parseTime("5点一个人", HAIRCUT_TIME_OPTIONS), "17:00");
});

test("理发令牌带场景前缀：拒绝无前缀或跨场景伪造令牌", async () => {
  const proposal = await signProposal({
    uid: "u1",
    shopId: "shop-a",
    serviceId: "svc-a",
    startAt: new Date(Date.now() + 3600e3).toISOString(),
    people: 1,
    priceCents: 3800,
  });
  assert.equal((await verifyProposal(proposal))?.shopId, "shop-a");

  const legacyProposal = await signToken("proposal", { uid: "u1", shopId: "shop-a" }, "5m");
  const rentalProposal = await signToken("rental:proposal", { uid: "u1", shopId: "shop-a" }, "5m");
  assert.equal(await verifyProposal(legacyProposal), null);
  assert.equal(await verifyProposal(rentalProposal), null);

  const mLink = await signMerchantLink("b1", "shop-a");
  assert.deepEqual(
    { bid: (await verifyMerchantLink(mLink))?.bid, shopId: (await verifyMerchantLink(mLink))?.shopId },
    { bid: "b1", shopId: "shop-a" },
  );
  assert.equal(await verifyMerchantLink(await signToken("merchant", { bid: "b1", shopId: "shop-a" }, "5m")), null);

  const bind = await signShopBind("shop-a");
  assert.equal((await verifyShopBind(bind))?.shopId, "shop-a");
  assert.equal(await verifyShopBind(await signToken("bind", { shopId: "shop-a" }, "5m")), null);
});

test("多店商家鉴权：严格按预约所属 shopId 判权，拦截跨店越权", () => {
  const shopB = { id: "shop-b", ownerUserId: "owner-b", ownerOpenid: "wx-b" };
  const ownerA = { id: "owner-a", openid: "wx-a" };
  const ownerB = { id: "owner-b", openid: "wx-b" };

  // A 店店主尝试操作 B 店预约 → 必须拒绝
  const crossShop = evaluateBookingMerchantAccess({
    bookingId: "booking-b1",
    shop: shopB,
    user: ownerA,
    sig: null,
    demo: true,
  });
  assert.equal(crossShop.owner, false);
  assert.equal(crossShop.ok, false);

  // 伪造或串店的签名链接（bid 相同但 shopId 不匹配）→ 即使在演示模式也必须拒绝
  const wrongShopSig = evaluateBookingMerchantAccess({
    bookingId: "booking-b1",
    shop: shopB,
    user: ownerA,
    sig: { bid: "booking-b1", shopId: "shop-a" },
    demo: true,
  });
  assert.equal(wrongShopSig.sigOk, false);
  assert.equal(wrongShopSig.ok, false);

  // 合法的 B 店签名链接：演示模式允许，正式环境（demo=false）拒绝非店主
  const demoAllowed = evaluateBookingMerchantAccess({
    bookingId: "booking-b1",
    shop: shopB,
    user: ownerA,
    sig: { bid: "booking-b1", shopId: "shop-b" },
    demo: true,
  });
  assert.equal(demoAllowed.ok, true);

  const prodBlocked = evaluateBookingMerchantAccess({
    bookingId: "booking-b1",
    shop: shopB,
    user: ownerA,
    sig: { bid: "booking-b1", shopId: "shop-b" },
    demo: false,
  });
  assert.equal(prodBlocked.ok, false);

  // B 店店主本人 → 正式环境放行
  const ownerAllowed = evaluateBookingMerchantAccess({
    bookingId: "booking-b1",
    shop: shopB,
    user: ownerB,
    sig: null,
    demo: false,
  });
  assert.equal(ownerAllowed.owner, true);
  assert.equal(ownerAllowed.ok, true);
});

