import "dotenv/config";
import assert from "node:assert/strict";
import test from "node:test";

process.env.DATABASE_URL ||= "postgresql://postgres:postgres@localhost:54329/yintan";
process.env.SESSION_SECRET ||= "test-session-secret-0123456789abcdef";
process.env.TOKEN_SECRET ||= "test-token-secret-0123456789abcdef01";
process.env.CRON_SECRET ||= "test-cron-secret";

import type { LlmChatClient } from "../src/core/agent/runner";
import { runSceneAction, runSceneLLMWithMeta } from "../src/core/agent/runner";
import { db } from "../src/core/db";
import type { StreamEvent } from "../src/core/cards";
import { addDays, todaySh } from "../src/core/time";
import { rentalScene, resolveRentalScope } from "../src/scenes/rental";
import type { RentalMessageCard } from "../src/scenes/rental/cards";
import { claimsConfirmCard } from "../src/scenes/rental/reconcile";

type Round = { content?: string; toolCall?: { name: string; args: Record<string, unknown> } };

/** 按轮次回放的假大模型：每次 create() 取下一轮脚本 */
function scriptedClient(rounds: Round[]): LlmChatClient {
  let i = 0;
  return {
    chat: {
      completions: {
        async create() {
          const r = rounds[Math.min(i++, rounds.length - 1)];
          return {
            async *[Symbol.asyncIterator]() {
              if (r.content) yield { choices: [{ delta: { content: r.content } }] };
              if (r.toolCall) {
                yield {
                  choices: [
                    {
                      delta: {
                        tool_calls: [{ index: 0, id: `call-${i}`, function: { name: r.toolCall.name, arguments: JSON.stringify(r.toolCall.args) } }],
                      },
                    },
                  ],
                };
              }
              yield { choices: [{ delta: {} }], usage: { prompt_tokens: 10, completion_tokens: 5 } };
            },
          };
        },
      },
    },
  } as unknown as LlmChatClient;
}

const PROPERTY = "prop-hj-2b-warm";
const CLAIM = "好的，已为您生成预约确认卡，请点击下方确认提交。";

async function withCtx<T>(fn: (ctx: Awaited<ReturnType<typeof rentalScene.loadContext>>) => Promise<T>): Promise<T> {
  const user = await db.user.create({ data: {} });
  try {
    const ctx = await rentalScene.loadContext(user, {}, resolveRentalScope({ city: "yintan" }));
    ctx.slots.orderDraft = { kind: "VIEWING", intent: "SALE", propertyId: PROPERTY, viewingMode: "IN_PERSON", guests: 1 };
    return await fn(ctx);
  } finally {
    await db.user.delete({ where: { id: user.id } }).catch(() => {});
  }
}

async function runLlm(rounds: Round[]) {
  return withCtx(async (ctx) => {
    const events: StreamEvent<RentalMessageCard>[] = [];
    const { turn } = await runSceneLLMWithMeta(rentalScene, ctx, "conv-consistency", "改到后天下午3点", (e) => events.push(e as StreamEvent<RentalMessageCard>), {
      client: scriptedClient(rounds),
      messages: [{ role: "system", content: "test" }],
    });
    return { turn, events };
  });
}

test("claimsConfirmCard：识别“已生成/请点击确认”承诺，不误伤正常引导语", () => {
  assert.equal(claimsConfirmCard("好的，已为您生成预约确认卡，请点击下方确认提交。"), true);
  assert.equal(claimsConfirmCard("已帮您改到后天 15:00，请点击下方确认"), true);
  assert.equal(claimsConfirmCard("请选择方便的看房方式与时段，选好后即可生成确认单："), false);
  assert.equal(claimsConfirmCard("这套房朝南，有电梯，总价 26 万。"), false);
});

test("文字声称已生成确认卡但模型没调用工具：撤回错误文字并重新下发时段卡", async () => {
  const { turn, events } = await runLlm([{ content: CLAIM }]);
  assert.ok(!turn.cards.some((c) => c.type === "rental_confirm"));
  assert.ok(turn.cards.some((c) => c.type === "viewing_slot_picker"), "补发时段选择卡");
  assert.ok(!turn.content.includes("已为您生成预约确认卡"), "撤回错误承诺");
  assert.match(turn.content, /还没有真正生成/);
  assert.ok(events.some((e) => e.t === "reset"), "前端收到 reset 清掉错误气泡");
});

test("工具报错（时间不在可约网格）后模型仍声称已生成：同样被纠正", async () => {
  const date = addDays(todaySh(), 3);
  const { turn } = await runLlm([
    { toolCall: { name: "preparePropertyOrder", args: { kind: "VIEWING", propertyId: PROPERTY, intent: "SALE", viewingMode: "IN_PERSON", date, time: "08:00" } } },
    { content: CLAIM },
  ]);
  assert.equal(turn.toolTrace?.[0]?.ok, false);
  assert.ok(!turn.cards.some((c) => c.type === "rental_confirm"));
  assert.ok(turn.cards.some((c) => c.type === "viewing_slot_picker"));
  assert.match(turn.content, /还没有真正生成/);
});

test("正常路径：工具成功产出确认卡时文字原样保留，不触发纠正", async () => {
  const date = addDays(todaySh(), 30);
  const { turn, events } = await runLlm([
    { toolCall: { name: "preparePropertyOrder", args: { kind: "VIEWING", propertyId: PROPERTY, intent: "SALE", viewingMode: "VIDEO", date, time: "10:30" } } },
    { content: CLAIM },
  ]);
  assert.ok(turn.cards.some((c) => c.type === "rental_confirm"));
  assert.ok(turn.content.includes("已为您生成预约确认卡"));
  assert.ok(!events.some((e) => e.t === "reset"));
});

test("卡片动作选了不可约时间：不再抛通用错误，而是说明原因并刷新时段卡", async () => {
  await withCtx(async (ctx) => {
    const date = addDays(todaySh(), 3);
    const turn = await runSceneAction(
      rentalScene,
      ctx,
      { type: "pick_viewing_slot", propertyId: PROPERTY, intent: "SALE", viewingMode: "IN_PERSON", date, time: "17:30", guests: 1 },
      () => {},
    );
    assert.ok(!turn.cards.some((c) => c.type === "rental_confirm"));
    assert.ok(turn.cards.some((c) => c.type === "viewing_slot_picker"));
    assert.match(turn.content, /暂时无法预约/);
  });
});

test.after(async () => {
  await db.$disconnect();
});
