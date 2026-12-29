import "dotenv/config";
import assert from "node:assert/strict";
import test from "node:test";
import type { LlmChatClient } from "../src/core/agent/runner";
import { FACT_CHECK_NOTICE_TEXT } from "../src/core/agent/verify";
import { db } from "../src/core/db";
import { HttpError } from "../src/core/http";
import { assertProviderAccess } from "../src/core/provider";
import { signShopBind } from "../src/scenes/haircut/domain/tokens";
import {
  createRentalBlock,
  deleteRentalBlock,
  listRentalBlocks,
} from "../src/scenes/rental/domain/availability";
import { summarizeSelectedComparison } from "../src/scenes/rental/domain/compare-summary";
import { DEFAULT_CITY_ID, queryRentalListings } from "../src/scenes/rental/domain/discovery";
import { importRentalBundle } from "../src/scenes/rental/domain/import";
import {
  createPropertyOrder,
  orderFullInclude,
  proposeStayOrder,
  toRentalOrderView,
} from "../src/scenes/rental/domain/order";
import { signRentalBind, verifyRentalBind } from "../src/scenes/rental/domain/tokens";

const HAIAN_PROVIDER = "provider-yintan-haian";
const SUNNY_PROVIDER = "provider-yintan-sunny";

function makeFakeStreamClient(chunks: string[], opts?: { failAfterFirst?: boolean }): {
  client: LlmChatClient;
  readonly calls: number;
  readonly lastParams: Record<string, unknown> | null;
} {
  const state = { calls: 0, lastParams: null as Record<string, unknown> | null };
  const client = {
    chat: {
      completions: {
        async create(params: Record<string, unknown>) {
          state.calls += 1;
          state.lastParams = params;
          return {
            async *[Symbol.asyncIterator]() {
              for (let i = 0; i < chunks.length; i++) {
                yield { choices: [{ delta: { content: chunks[i] } }] };
                if (opts?.failAfterFirst && i === 0) {
                  throw new Error("simulated stream drop");
                }
              }
              yield {
                choices: [{ delta: {} }],
                usage: {
                  prompt_tokens: 180,
                  completion_tokens: 48,
                  prompt_tokens_details: { cached_tokens: 60 },
                },
              };
            },
          };
        },
      },
    },
  } as unknown as LlmChatClient;

  return {
    client,
    get calls() {
      return state.calls;
    },
    get lastParams() {
      return state.lastParams;
    },
  };
}

test("1. queryRentalListings 双态隔离与 3 维筛选", async () => {
  const all = await queryRentalListings({ cityId: DEFAULT_CITY_ID, intent: "ALL" });
  assert.ok(all.total >= 6, `expected >=6 seeded properties, got ${all.total}`);
  assert.equal(all.scopeProvider, null);
  assert.ok(all.districts.length >= 2);

  const haian = await queryRentalListings({
    cityId: DEFAULT_CITY_ID,
    scopeProviderId: HAIAN_PROVIDER,
    intent: "ALL",
  });
  assert.ok(haian.items.length > 0);
  assert.equal(haian.scopeProvider?.id, HAIAN_PROVIDER);
  assert.ok(haian.items.every((p) => p.providerId === HAIAN_PROVIDER));

  const sunny = await queryRentalListings({
    cityId: DEFAULT_CITY_ID,
    scopeProviderId: SUNNY_PROVIDER,
    intent: "ALL",
  });
  assert.ok(sunny.items.length > 0);
  assert.equal(sunny.scopeProvider?.id, SUNNY_PROVIDER);
  assert.ok(sunny.items.every((p) => p.providerId === SUNNY_PROVIDER));

  const saleOnly = await queryRentalListings({ cityId: DEFAULT_CITY_ID, intent: "SALE" });
  assert.ok(saleOnly.items.length > 0);
  assert.ok(saleOnly.items.every((p) => p.saleEnabled));

  const videoOnly = await queryRentalListings({ cityId: DEFAULT_CITY_ID, intent: "ALL", hasVideo: true });
  assert.ok(videoOnly.items.length > 0);
  assert.ok(videoOnly.items.every((p) => p.hasVideo));

  const westOnly = await queryRentalListings({
    cityId: DEFAULT_CITY_ID,
    intent: "ALL",
    districtId: "dist-yintan-west",
  });
  assert.ok(westOnly.items.length > 0);
  assert.ok(westOnly.items.every((p) => p.districtName.includes("西")));
});

test("2. rental:bind 签名与跨场景令牌隔离", async () => {
  const ownerToken = await signRentalBind(HAIAN_PROVIDER, "OWNER");
  const ownerPayload = await verifyRentalBind(ownerToken);
  assert.equal(ownerPayload?.providerId, HAIAN_PROVIDER);
  assert.equal(ownerPayload?.role, "OWNER");

  const staffToken = await signRentalBind(SUNNY_PROVIDER, "STAFF");
  const staffPayload = await verifyRentalBind(staffToken);
  assert.equal(staffPayload?.providerId, SUNNY_PROVIDER);
  assert.equal(staffPayload?.role, "STAFF");

  // 理发场景绑定令牌不得通过房产场景校验
  const haircutToken = await signShopBind("yintan-01");
  assert.equal(await verifyRentalBind(haircutToken), null);
  assert.equal(await verifyRentalBind("not-a-jwt"), null);
});

test("3. toRentalOrderView 手机号脱敏与跨商户审计拒绝", async () => {
  const user = await db.user.create({
    data: { nickname: "p2-phone-user", phone: "13812345678" },
  });
  let orderId: string | null = null;
  try {
    const proposal = await proposeStayOrder({
      userId: user.id,
      scopeKey: `city:${DEFAULT_CITY_ID}`,
      propertyId: "prop-hj-2b-warm",
      checkIn: "2027-01-10",
      checkOut: "2027-01-14",
      guests: 2,
    });
    const created = await createPropertyOrder({
      user,
      token: proposal.card.token,
      idempotencyKey: `p2-phone-${Date.now()}`,
    });
    orderId = created.order.id;

    const full = await db.propertyOrder.findUniqueOrThrow({
      where: { id: orderId },
      include: orderFullInclude,
    });

    const userView = toRentalOrderView(full);
    assert.equal(userView.customerPhoneMasked, undefined);
    assert.equal(userView.hasCustomerPhone, undefined);

    const merchantView = toRentalOrderView(full, { forMerchant: true });
    assert.equal(merchantView.customerPhoneMasked, "138****5678");
    assert.equal(merchantView.hasCustomerPhone, true);
    assert.ok(merchantView.unitLabel);

    // 未绑定商户尝试访问应抛 403 且写入 auth.cross_provider_denied 审计日志
    await assert.rejects(
      () =>
        assertProviderAccess({
          providerId: HAIAN_PROVIDER,
          userId: user.id,
          targetType: "PropertyOrder",
          targetId: orderId!,
          action: "order.view_phone",
        }),
      (err: unknown) => err instanceof HttpError && err.status === 403,
    );

    const audit = await db.auditLog.findFirst({
      where: { actorId: user.id, targetId: orderId, action: "auth.cross_provider_denied", result: "deny" },
    });
    assert.ok(audit, "expected AuditLog auth.cross_provider_denied");
  } finally {
    if (orderId) {
      await db.propertyOrder.delete({ where: { id: orderId } }).catch(() => {});
    }
    const convs = await db.conversation.findMany({ where: { userId: user.id }, select: { id: true } });
    if (convs.length) {
      await db.message.deleteMany({ where: { conversationId: { in: convs.map((c) => c.id) } } });
      await db.conversation.deleteMany({ where: { id: { in: convs.map((c) => c.id) } } });
    }
    await db.auditLog.deleteMany({ where: { actorId: user.id } });
    await db.user.delete({ where: { id: user.id } }).catch(() => {});
  }
});

test("4. RentalBlock 创建、重叠拦截、STAY 冲突拦截与删除", async () => {
  const user = await db.user.create({ data: { nickname: "p2-block-user", phone: "13900001111" } });
  const createdBlockIds: string[] = [];
  let orderId: string | null = null;
  try {
    // 1. 正常创建锁档
    const block = await createRentalBlock({
      providerId: HAIAN_PROVIDER,
      unitId: "unit-hj-2b-1",
      startDate: "2027-02-01",
      endDate: "2027-02-06",
      reason: "线下老客续租",
    });
    createdBlockIds.push(block.id);

    // 2. 重叠锁档应抛 409 block_conflict
    await assert.rejects(
      () =>
        createRentalBlock({
          providerId: HAIAN_PROVIDER,
          unitId: "unit-hj-2b-1",
          startDate: "2027-02-04",
          endDate: "2027-02-08",
        }),
      (err: unknown) => err instanceof HttpError && err.status === 409 && err.code === "block_conflict",
    );

    // 3. listRentalBlocks 应返回套间与该锁档
    const listed = await listRentalBlocks(HAIAN_PROVIDER);
    assert.ok(listed.units.some((u) => u.id === "unit-hj-2b-1"));
    assert.ok(listed.blocks.some((b) => b.id === block.id));

    // 4. 在不重叠日期先建一笔 STAY 订单，再对其重叠日期锁档应抛 409 stay_conflict
    const proposal = await proposeStayOrder({
      userId: user.id,
      scopeKey: `city:${DEFAULT_CITY_ID}`,
      propertyId: "prop-hj-2b-warm",
      checkIn: "2027-02-15",
      checkOut: "2027-02-20",
      guests: 2,
    });
    const created = await createPropertyOrder({
      user,
      token: proposal.card.token,
      idempotencyKey: `p2-block-stay-${Date.now()}`,
    });
    orderId = created.order.id;

    await assert.rejects(
      () =>
        createRentalBlock({
          providerId: HAIAN_PROVIDER,
          unitId: "unit-hj-2b-1",
          startDate: "2027-02-18",
          endDate: "2027-02-22",
        }),
      (err: unknown) => err instanceof HttpError && err.status === 409 && err.code === "stay_conflict",
    );

    // 5. 错商户删除应抛 404/403
    await assert.rejects(
      () => deleteRentalBlock(SUNNY_PROVIDER, block.id),
      (err: unknown) => err instanceof HttpError && (err.status === 403 || err.status === 404),
    );

    // 6. 正确商户释放锁档
    const deleted = await deleteRentalBlock(HAIAN_PROVIDER, block.id);
    assert.equal(deleted.id, block.id);
    const afterDelete = await listRentalBlocks(HAIAN_PROVIDER);
    assert.ok(!afterDelete.blocks.some((b) => b.id === block.id));
  } finally {
    if (orderId) {
      await db.propertyOrder.delete({ where: { id: orderId } }).catch(() => {});
    }
    if (createdBlockIds.length) {
      await db.rentalBlock.deleteMany({ where: { id: { in: createdBlockIds } } });
    }
    const convs = await db.conversation.findMany({ where: { userId: user.id }, select: { id: true } });
    if (convs.length) {
      await db.message.deleteMany({ where: { conversationId: { in: convs.map((c) => c.id) } } });
      await db.conversation.deleteMany({ where: { id: { in: convs.map((c) => c.id) } } });
    }
    await db.user.delete({ where: { id: user.id } }).catch(() => {});
  }
});

test("5. summarizeSelectedComparison 单次流式 LLM、V5a 核验、配额/异常降级与私域过滤", async () => {
  const userId = "p2-compare-eval-user";

  // 5a. 默认 mock 降级：不消耗日 AI 配额，返回确定性摘要
  let quotaCalled = false;
  const mockRes = await summarizeSelectedComparison({
    propertyIds: ["prop-hj-2b-warm", "prop-yg-2b-seaview"],
    cityId: DEFAULT_CITY_ID,
    intent: "RENT",
    stayDays: 30,
    userId,
    consumeAiQuota: async () => {
      quotaCalled = true;
      return true;
    },
  });
  assert.equal(quotaCalled, false, "mock mode must not consume daily AI quota");
  assert.equal(mockRes.items.length, 2);
  assert.equal(mockRes.traceMeta.channel, "action");
  assert.equal(mockRes.traceMeta.fallbackReason, "llm_mock");
  assert.ok(mockRes.content.includes("对比"));

  // 5b. 注入流式 LLM：单次无 tools 调用 + 透传 usage
  const fakeOk = makeFakeStreamClient(["海景花园更适合冬季带父母常住，", "阳光海岸高楼层看海视野更开阔。"]);
  const deltas: string[] = [];
  let aggregatedCount = 0;
  const llmRes = await summarizeSelectedComparison({
    propertyIds: ["prop-hj-2b-warm", "prop-yg-2b-seaview"],
    cityId: DEFAULT_CITY_ID,
    intent: "RENT",
    stayDays: 30,
    userId,
    client: fakeOk.client,
    consumeAiQuota: async () => true,
    onAggregated: ({ items }) => {
      aggregatedCount = items.length;
    },
    onDelta: (d) => deltas.push(d),
  });
  assert.equal(fakeOk.calls, 1);
  assert.equal(fakeOk.lastParams?.tools, undefined, "single-shot compare summary must not pass tools");
  assert.equal(aggregatedCount, 2);
  assert.equal(llmRes.traceMeta.channel, "llm");
  assert.equal(llmRes.traceMeta.factCheckMismatch, false);
  assert.equal(llmRes.traceMeta.usage?.promptTokens, 180);
  assert.equal(deltas.join(""), llmRes.content);

  // 5c. V5a 事实核验：编造 ¥666 价格追加校对提示
  const fakeHallu = makeFakeStreamClient(["海景花园连住30天总价仅需¥666，性价比无敌。"]);
  const halluRes = await summarizeSelectedComparison({
    propertyIds: ["prop-hj-2b-warm", "prop-yg-2b-seaview"],
    cityId: DEFAULT_CITY_ID,
    intent: "RENT",
    stayDays: 30,
    userId,
    client: fakeHallu.client,
    consumeAiQuota: async () => true,
  });
  assert.equal(halluRes.traceMeta.factCheckMismatch, true);
  assert.ok(halluRes.content.endsWith(FACT_CHECK_NOTICE_TEXT));

  // 5d. 日配额耗尽：不调用 LLM 客户端，优雅回退确定性摘要
  const fakeQuota = makeFakeStreamClient(["不应调用"]);
  const quotaRes = await summarizeSelectedComparison({
    propertyIds: ["prop-hj-2b-warm", "prop-yg-2b-seaview"],
    cityId: DEFAULT_CITY_ID,
    intent: "SALE",
    userId,
    client: fakeQuota.client,
    consumeAiQuota: async () => false,
  });
  assert.equal(fakeQuota.calls, 0);
  assert.equal(quotaRes.traceMeta.fallbackReason, "daily_quota");
  assert.ok(quotaRes.content.includes("对比"));

  // 5e. 流式中断异常：触发 onReset 并回退确定性摘要
  const fakeErr = makeFakeStreamClient(["半截输出", "不会到达"], { failAfterFirst: true });
  let resetCalled = false;
  const errRes = await summarizeSelectedComparison({
    propertyIds: ["prop-hj-2b-warm", "prop-yg-2b-seaview"],
    cityId: DEFAULT_CITY_ID,
    intent: "SALE",
    userId,
    client: fakeErr.client,
    consumeAiQuota: async () => true,
    onReset: () => {
      resetCalled = true;
    },
  });
  assert.equal(resetCalled, true);
  assert.ok(errRes.traceMeta.fallbackReason?.includes("simulated stream drop"));
  assert.ok(errRes.content.includes("对比"));

  // 5f. 私域态跨商户 ID 注入过滤
  const isolated = await summarizeSelectedComparison({
    propertyIds: ["prop-hj-2b-warm", "prop-yh-2b-apt"],
    cityId: DEFAULT_CITY_ID,
    scopeProviderId: HAIAN_PROVIDER,
    intent: "RENT",
    stayDays: 7,
    userId,
  });
  assert.deepEqual(
    isolated.items.map((x) => x.id),
    ["prop-hj-2b-warm"],
  );
});

test("6. importRentalBundle 参数校验、幂等 upsert、hasVideo 自动同步与向量回写", async () => {
  const testPropId = `prop-p2-import-test-${Date.now()}`;
  const mockEmbedder = async (texts: readonly string[]) => texts.map(() => [0.1, 0.2, 0.3, 0.4]);

  try {
    // 6a. 缺少 saleConfig 应抛出校验错误
    await assert.rejects(() =>
      importRentalBundle({
        properties: [
          {
            id: testPropId,
            providerId: HAIAN_PROVIDER,
            districtId: "dist-yintan-west",
            communityId: "comm-haijing-huayuan",
            title: "无效房源",
            layout: "2室1厅",
            areaSqm: 80,
            description: "缺少 saleConfig 的测试房源",
            coverPosterKey: "rental/posters/hj-2b-warm.svg",
            saleEnabled: true,
            rentEnabled: false,
          },
        ],
      }),
    );

    // 6b. 导入带 APPROVED 视频的新房源
    const r1 = await importRentalBundle(
      {
        properties: [
          {
            id: testPropId,
            providerId: HAIAN_PROVIDER,
            cityId: DEFAULT_CITY_ID,
            districtId: "dist-yintan-west",
            communityId: "comm-haijing-huayuan",
            title: "Phase2 导入测试两居",
            subtitle: "自动同步 hasVideo 与向量",
            layout: "2室1厅1卫",
            bedrooms: 2,
            areaSqm: 79,
            hasElevator: true,
            orientation: "朝南",
            seaView: false,
            maxGuests: 4,
            amenities: ["电梯", "供暖"],
            highlights: ["实拍测试"],
            description: "导入测试房源描述，电梯朝南供暖齐全。",
            coverPosterKey: "rental/posters/hj-2b-warm.svg",
            saleEnabled: true,
            saleConfig: { listPriceWan: 26, unitPricePerSqm: 3291, propertyRights: "70年大产权", negotiable: true },
            rentEnabled: false,
            units: [{ unitLabel: "测试101室" }],
            media: [
              {
                type: "VIDEO",
                roomTag: "living",
                storageKey: "rental/videos/test-import.mp4",
                posterKey: "rental/posters/hj-2b-warm.svg",
                durationSec: 52,
                caption: "导入测试视频走拍",
                moderationStatus: "APPROVED",
              },
            ],
          },
        ],
      },
      { embedder: mockEmbedder },
    );

    assert.equal(r1.imported, 1);
    assert.equal(r1.embeddingsUpdated, 1);

    const p1 = await db.property.findUniqueOrThrow({ where: { id: testPropId } });
    assert.equal(p1.hasVideo, true);
    assert.equal(p1.primaryVideoDurationSec, 52);
    assert.deepEqual(p1.descriptionEmbedding, [0.1, 0.2, 0.3, 0.4]);

    // 6c. 二次幂等导入（replaceMedia=true，移除视频仅留图片）应自动回写 hasVideo=false
    await importRentalBundle(
      {
        properties: [
          {
            id: testPropId,
            providerId: HAIAN_PROVIDER,
            cityId: DEFAULT_CITY_ID,
            districtId: "dist-yintan-west",
            communityId: "comm-haijing-huayuan",
            title: "Phase2 导入测试两居（无视频版）",
            layout: "2室1厅1卫",
            areaSqm: 79,
            description: "更新后的房源描述。",
            coverPosterKey: "rental/posters/hj-2b-warm.svg",
            saleEnabled: true,
            saleConfig: { listPriceWan: 25.5, unitPricePerSqm: 3228 },
            rentEnabled: false,
            replaceMedia: true,
            media: [
              {
                type: "IMAGE",
                roomTag: "living",
                storageKey: "rental/posters/hj-2b-warm.svg",
                caption: "仅静态图片",
                moderationStatus: "APPROVED",
              },
            ],
          },
        ],
      },
      { embedder: mockEmbedder },
    );

    const p2 = await db.property.findUniqueOrThrow({ where: { id: testPropId } });
    assert.equal(p2.hasVideo, false);
    assert.equal(p2.primaryVideoDurationSec, null);
  } finally {
    await db.propertyMedia.deleteMany({ where: { propertyId: testPropId } });
    await db.rentalUnit.deleteMany({ where: { propertyId: testPropId } });
    await db.property.delete({ where: { id: testPropId } }).catch(() => {});
  }
});

test.after(async () => {
  await db.$disconnect();
});
