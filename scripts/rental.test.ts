import "dotenv/config";
import assert from "node:assert/strict";
import test from "node:test";

process.env.DATABASE_URL ||= "postgresql://postgres:postgres@localhost:54329/yintan";
process.env.SESSION_SECRET ||= "test-session-secret-0123456789abcdef";
process.env.TOKEN_SECRET ||= "test-token-secret-0123456789abcdef01";
process.env.CRON_SECRET ||= "test-cron-secret";

import { runSceneAction, runSceneTextWithMeta } from "../src/core/agent/runner";
import { createFactLedger, recordFacts, verifyTurnFacts } from "../src/core/agent/verify";
import { db } from "../src/core/db";
import { HttpError } from "../src/core/http";
import { assertProviderAccess } from "../src/core/provider";
import { addDays, todaySh } from "../src/core/time";
import { rentalScene, resolveRentalScope } from "../src/scenes/rental";
import { createRentalBlock } from "../src/scenes/rental/domain/availability";
import { buildRuleOrderBriefing, formatBriefingNotifyLine, parseOrderAiBriefing } from "../src/scenes/rental/domain/briefing";
import { matchCommunityByFuzzyName, normalizeAsrRealEstateText } from "../src/scenes/rental/domain/draft-extract";
import { estimatePurchaseCost, factsFromPurchaseCost } from "../src/scenes/rental/domain/purchase-cost";
import { getRentalCityProfile } from "../src/scenes/rental/domain/city-profile";
import { parseRentConfig } from "../src/scenes/rental/domain/config";
import { bucket2h, bucket30m, eventActorKey, isOffHoursSh, normalizeTrafficSource } from "../src/scenes/rental/domain/events";
import { appendTrafficSource, buildMomentsCopy, buildPropertySharePath } from "../src/scenes/rental/domain/share";
import { discoverProperties } from "../src/scenes/rental/domain/discovery";
import { parseRemarkFastPath } from "../src/scenes/rental/fallback";
import {
  buildRentalNotifications,
  buildViewingRemindNotifications,
  isValidRentalNotifyEvent,
  notifyViewingReminder,
} from "../src/scenes/rental/domain/notify";
import { createPropertyOrder, proposeStayOrder, proposeViewingOrder } from "../src/scenes/rental/domain/order";
import { calculateStayQuote, factsFromQuote } from "../src/scenes/rental/domain/pricing";
import { getViewingSchedule } from "../src/scenes/rental/domain/viewing";
import { transitionPropertyOrder } from "../src/scenes/rental/workflow";
import { parseWechatSceneKey } from "../src/scenes/wechat";

test("pricing.ts + V5a：跨季/节假日按天阶梯算价与输出事实账本零矛盾校验", () => {
  const cfg = parseRentConfig({
    minStayDays: 2,
    depositCents: 100000,
    utilityNote: "7天内包水电",
    baseDailyCents: 15000,
    seasonalDailyRates: [
      { name: "暑期旺季", months: [7, 8], dailyCents: 26000 },
      { name: "冬季淡季", months: [11, 12, 1, 2, 3, 4], dailyCents: 10000 },
    ],
    specialDateRates: [{ name: "国庆假期", start: "2026-10-01", end: "2026-10-08", dailyCents: 30000 }],
    durationDiscounts: [
      { minDays: 7, rate: 0.9, label: "周租 7 天起 9 折" },
      { minDays: 30, rate: 0.72, label: "月租 30 天起 7.2 折" },
      { minDays: 90, rate: 0.62, label: "季租 90 天起 6.2 折" },
    ],
  })!;

  // 1. 跨常规 + 国庆节假日 10 天（9月29-30日2晚×150 + 10月1-8日8晚×300 = 2700元 × 0.9 = 2430元）
  const holidayQuote = calculateStayQuote(cfg, "2026-09-29", "2026-10-09");
  assert.equal(holidayQuote.days, 10);
  assert.equal(holidayQuote.subtotalCents, 2 * 15000 + 8 * 30000);
  assert.equal(holidayQuote.discountRate, 0.9);
  assert.equal(holidayQuote.estPriceCents, 243000);
  assert.equal(holidayQuote.savedCents, 27000);

  // 2. 冬季 60 天月租档（60×100 = 6000元 × 0.72 = 4320元）
  const winterQuote = calculateStayQuote(cfg, "2026-12-01", "2027-01-30");
  assert.equal(winterQuote.days, 60);
  assert.equal(winterQuote.discountRate, 0.72);
  assert.equal(winterQuote.estPriceCents, 432000);

  // 3. 起住天数与上限校验
  assert.throws(() => calculateStayQuote(cfg, "2026-12-01", "2026-12-02"), /最少连住 2 晚/);
  assert.throws(() => calculateStayQuote(cfg, "2026-12-01", "2027-07-01"), /最长支持 180 天/);

  // 4. V5a 输出事实账本核验联动
  const ledger = createFactLedger();
  recordFacts(ledger, factsFromQuote(winterQuote));
  assert.equal(verifyTurnFacts("冬季连住 60 晚享 7.2 折，总价 ¥4,320，日均 ¥72。", ledger).ok, true);
  assert.equal(verifyTurnFacts("冬季 60 晚特惠只要 ¥3,500，打 5 折！", ledger).ok, false);
});

// 租房空档断言使用远期入住日：本地 demo 库里日常演示产生的预约/锁档不会落到这个窗口，避免测试依赖库内实时订单
const FAR_CHECK_IN = addDays(todaySh(), 150);

test("discoverProperties：共享 RAG 联动、视频筛选与 caption 重排、零结果柔性松绑与 V0 私域隔离", async () => {
  const prevMode = process.env.LLM_MODE;
  process.env.LLM_MODE = "mock";
  try {
    // 1. 复合模糊查询：冬季带父母供暖买菜 + 60 天算价
    const winter = await discoverProperties({
      cityId: "yintan",
      intent: "RENT",
      geoQuery: "冬季集中供暖 早市买菜 医院 老人过冬",
      listingQuery: "电梯两居 供暖 父母",
      bedrooms: 2,
      hasElevator: true,
      hasCentralHeating: true,
      stayDays: 60,
      checkIn: FAR_CHECK_IN,
    });
    assert.ok(winter.items.length >= 2);
    assert.ok(winter.ragHits.length >= 1, "应命中共享银滩供暖/西区知识切片");
    assert.ok(winter.sourcesCard, "应生成通用 knowledge_sources 引用卡");
    assert.equal(winter.items[0].communityId, "comm-haijing-huayuan", "海景花园供暖两居应排首位");
    assert.equal(winter.items[0].rentQuote?.days, 60);
    assert.equal(winter.items[0].rentQuote?.discountRate, 0.72);

    // 2. hasVideo=true 硬过滤 + 视频 caption 语义重排（洗烘一体机仅在悦海公馆视频 caption 出现）
    const videoOnly = await discoverProperties({
      cityId: "yintan",
      intent: "RENT",
      listingQuery: "洗烘一体机 千兆宽带 酒店级",
      hasVideo: true,
      stayDays: 7,
      checkIn: FAR_CHECK_IN,
    });
    assert.ok(videoOnly.items.length >= 1);
    assert.ok(videoOnly.items.every((p) => p.hasVideo), "hasVideo=true 必须严格过滤掉无视频房源");
    assert.equal(videoOnly.items[0].id, "prop-yh-2b-apt", "视频 caption 语义重排应把悦海公馆置顶");

    // 3. 零结果自动柔性松绑（故意给极严苛预算，触发自动放宽并带 relaxedReason）
    const relaxed = await discoverProperties({
      cityId: "yintan",
      intent: "SALE",
      bedrooms: 2,
      maxBudgetWan: 5,
    });
    assert.ok(relaxed.items.length >= 1, "零结果应自动柔性松绑返回备选");
    assert.ok(relaxed.relaxedReason, "柔性松绑必须显式告知 relaxedReason");

    // 4. V0 单商户私域隔离：阳光海居私域下绝不泄露银滩海岸房源
    const privateOnly = await discoverProperties({
      cityId: "yintan",
      scopeProviderId: "provider-yintan-sunny",
      intent: "RENT",
      listingQuery: "两居 供暖 海景",
      stayDays: 30,
    });
    assert.ok(privateOnly.items.length >= 1);
    assert.ok(
      privateOnly.items.every((p) => p.providerId === "provider-yintan-sunny"),
      "私域态绝不能返回竞品商户房源",
    );

    // 5. 场景对话入口（mock 降级 + 0-Token action 闭环）
    const u = await db.user.create({ data: { nickname: "rental-chat-test" } });
    try {
      const scope = resolveRentalScope({ city: "yintan", mode: "rent" });
      const ctx = await rentalScene.loadContext(u, {}, scope);
      const turn = await runSceneTextWithMeta(
        rentalScene,
        ctx,
        "conv-rental-test",
        "冬天带父母住俩月，要供暖好买菜方便、电梯两居，对比几套",
        () => {},
      );
      assert.ok(turn.turn.cards.some((c) => c.type === "property_comparison"));
      assert.ok(turn.turn.cards.some((c) => c.type === "knowledge_sources"));

      const actTurn = await runSceneAction(rentalScene, ctx, { type: "quick", name: "compare_buy" }, () => {});
      assert.ok(actTurn.cards.some((c) => c.type === "property_comparison" && c.intent === "SALE"));
    } finally {
      await db.user.delete({ where: { id: u.id } });
    }
  } finally {
    process.env.LLM_MODE = prevMode;
  }
});

test("PostgreSQL 并发防撞与交易闭环：看房双并发409、租房双并发409、同日无缝衔接、多套间分配、RentalBlock锁档、在租客提示与跨商户403", async () => {
  const [u1, u2, u3, outsider] = await Promise.all([
    db.user.create({ data: { nickname: "rental-u1", phone: "13900000001" } }),
    db.user.create({ data: { nickname: "rental-u2", phone: "13900000002" } }),
    db.user.create({ data: { nickname: "rental-u3", phone: "13900000003" } }),
    db.user.create({ data: { nickname: "rental-outsider", phone: "13900000004" } }),
  ]);
  const createdUserIds = [u1.id, u2.id, u3.id, outsider.id];
  const createdOrderIds: string[] = [];
  const createdBlockIds: string[] = [];
  const baseDay = addDays(todaySh(), 40);

  try {
    // 1. 看房并发防撞：同一顾问同一时段，两人同时提交 → 1 成功 + 1 个 409 slot_taken
    const viewDate = addDays(todaySh(), 3);
    const [p1, p2] = await Promise.all([
      proposeViewingOrder({
        userId: u1.id,
        scopeKey: "city:yintan",
        propertyId: "prop-hj-2b-warm",
        intent: "SALE",
        viewingMode: "IN_PERSON",
        date: viewDate,
        time: "10:00",
      }),
      proposeViewingOrder({
        userId: u2.id,
        scopeKey: "city:yintan",
        propertyId: "prop-yg-2b-seaview", // 同一家商户同一顾问
        intent: "SALE",
        viewingMode: "IN_PERSON",
        date: viewDate,
        time: "10:00",
      }),
    ]);

    const viewResults = await Promise.allSettled([
      createPropertyOrder({ user: u1, token: p1.card.token, idempotencyKey: `idem-v1-${Date.now()}` }),
      createPropertyOrder({ user: u2, token: p2.card.token, idempotencyKey: `idem-v2-${Date.now()}` }),
    ]);
    const viewOk = viewResults.filter((r) => r.status === "fulfilled");
    const viewFail = viewResults.filter((r) => r.status === "rejected");
    assert.equal(viewOk.length, 1, "同一带看人同一时段只能成功 1 笔");
    assert.equal(viewFail.length, 1, "并发撞单必须被 GIST 约束拦截");
    const viewErr = (viewFail[0] as PromiseRejectedResult).reason;
    assert.ok(
      viewErr instanceof HttpError && viewErr.status === 409,
      `看房并发撞单应返回 409 HttpError，实际: ${viewErr instanceof Error ? `${viewErr.name}: ${viewErr.message}` : String(viewErr)}`,
    );
    createdOrderIds.push((viewOk[0] as PromiseFulfilledResult<Awaited<ReturnType<typeof createPropertyOrder>>>).value.order.id);

    // 2. 单套间租房并发防重租 + 同日退房/入住无缝衔接
    const ci1 = baseDay;
    const co1 = addDays(baseDay, 3);
    const co2 = addDays(baseDay, 6);
    const [s1, s2] = await Promise.all([
      proposeStayOrder({ userId: u1.id, scopeKey: "city:yintan", propertyId: "prop-hj-2b-warm", checkIn: ci1, checkOut: co1 }),
      proposeStayOrder({ userId: u2.id, scopeKey: "city:yintan", propertyId: "prop-hj-2b-warm", checkIn: ci1, checkOut: co1 }),
    ]);
    const stayResults = await Promise.allSettled([
      createPropertyOrder({ user: u1, token: s1.card.token, idempotencyKey: `idem-s1-${Date.now()}` }),
      createPropertyOrder({ user: u2, token: s2.card.token, idempotencyKey: `idem-s2-${Date.now()}` }),
    ]);
    const stayOk = stayResults.filter((r) => r.status === "fulfilled");
    const stayFail = stayResults.filter((r) => r.status === "rejected");
    assert.equal(stayOk.length, 1);
    assert.equal(stayFail.length, 1);
    const stayErr = (stayFail[0] as PromiseRejectedResult).reason;
    assert.ok(
      stayErr instanceof HttpError && stayErr.status === 409,
      `租房并发撞单应返回 409 HttpError，实际: ${stayErr instanceof Error ? `${stayErr.name}: ${stayErr.message}` : String(stayErr)}`,
    );
    const firstStayOrderId = (stayOk[0] as PromiseFulfilledResult<Awaited<ReturnType<typeof createPropertyOrder>>>).value.order.id;
    createdOrderIds.push(firstStayOrderId);

    // 同日退房 co1 与同日入住 co1 → 左闭右开 [) 必须无缝成功
    const backToBack = await proposeStayOrder({
      userId: u3.id,
      scopeKey: "city:yintan",
      propertyId: "prop-hj-2b-warm",
      checkIn: co1,
      checkOut: co2,
    });
    const b2bOrder = await createPropertyOrder({
      user: u3,
      token: backToBack.card.token,
      idempotencyKey: `idem-b2b-${Date.now()}`,
    });
    createdOrderIds.push(b2bOrder.order.id);
    assert.equal(b2bOrder.order.status, "PENDING");

    // 3. 同房型多套间（悦海公馆 2 套）：2 人并发成功且分不同套间，第 3 人 409
    const [m1, m2, m3] = await Promise.all([
      proposeStayOrder({ userId: u1.id, scopeKey: "city:yintan", propertyId: "prop-yh-2b-apt", checkIn: ci1, checkOut: co1 }),
      proposeStayOrder({ userId: u2.id, scopeKey: "city:yintan", propertyId: "prop-yh-2b-apt", checkIn: ci1, checkOut: co1 }),
      proposeStayOrder({ userId: u3.id, scopeKey: "city:yintan", propertyId: "prop-yh-2b-apt", checkIn: ci1, checkOut: co1 }),
    ]);
    const multiResults = await Promise.allSettled([
      createPropertyOrder({ user: u1, token: m1.card.token, idempotencyKey: `idem-m1-${Date.now()}` }),
      createPropertyOrder({ user: u2, token: m2.card.token, idempotencyKey: `idem-m2-${Date.now()}` }),
      createPropertyOrder({ user: u3, token: m3.card.token, idempotencyKey: `idem-m3-${Date.now()}` }),
    ]);
    const multiOk = multiResults.filter((r) => r.status === "fulfilled");
    const multiFail = multiResults.filter((r) => r.status === "rejected");
    assert.equal(multiOk.length, 2, "2 套物理套间应允许 2 人并发订成功");
    assert.equal(multiFail.length, 1, "第 3 人应被拦截 409");
    for (const okItem of multiOk) {
      createdOrderIds.push(
        (okItem as PromiseFulfilledResult<Awaited<ReturnType<typeof createPropertyOrder>>>).value.order.id,
      );
    }

    // 4. RentalBlock 线下锁档生效：锁住后无法提案预订
    const blkStart = addDays(baseDay, 15);
    const blkEnd = addDays(baseDay, 20);
    const block = await createRentalBlock({
      providerId: "provider-yintan-haian",
      unitId: "unit-hj-2b-1",
      startDate: blkStart,
      endDate: blkEnd,
      reason: "线下老客续租",
    });
    createdBlockIds.push(block.id);
    await assert.rejects(
      () =>
        proposeStayOrder({
          userId: u1.id,
          scopeKey: "city:yintan",
          propertyId: "prop-hj-2b-warm",
          checkIn: addDays(baseDay, 16),
          checkOut: addDays(baseDay, 19),
        }),
      /已无空房/,
    );

    // 5. 状态机完整流转 + 在租客看房提示 + 跨商户越权 403 & AuditLog
    const nearIn = addDays(todaySh(), 1);
    const nearOut = addDays(todaySh(), 4);
    const nearProp = await proposeStayOrder({
      userId: u1.id,
      scopeKey: "city:yintan",
      propertyId: "prop-hj-1b-sunny",
      checkIn: nearIn,
      checkOut: nearOut,
    });
    const nearOrder = await createPropertyOrder({
      user: u1,
      token: nearProp.card.token,
      idempotencyKey: `idem-near-${Date.now()}`,
    });
    createdOrderIds.push(nearOrder.order.id);

    const confirmed = await transitionPropertyOrder({ orderId: nearOrder.order.id, action: "confirm", actor: "merchant" });
    assert.equal(confirmed.status, "CONFIRMED");

    // 目标房近 3 天已有 CONFIRMED 在住租客 → 看房时段卡必须显式提示并默认推荐 VIDEO 模式
    const sched = await getViewingSchedule({ propertyId: "prop-hj-1b-sunny", providerId: "provider-yintan-sunny" });
    assert.equal(sched.defaultMode, "VIDEO");
    assert.ok(sched.occupiedNotice?.includes("微信视频带看"));
    assert.ok(sched.schedule.some((d) => d.occupiedByTenant));

    const checkedIn = await transitionPropertyOrder({ orderId: nearOrder.order.id, action: "check_in", actor: "merchant" });
    assert.equal(checkedIn.status, "CHECKED_IN");
    const completed = await transitionPropertyOrder({ orderId: nearOrder.order.id, action: "complete", actor: "merchant" });
    assert.equal(completed.status, "COMPLETED");

    // 跨商户越权尝试必须抛 403 并记入 AuditLog
    await assert.rejects(
      () =>
        assertProviderAccess({
          providerId: "provider-yintan-sunny",
          userId: outsider.id,
          targetType: "PropertyOrder",
          targetId: nearOrder.order.id,
          action: "order.confirm",
        }),
      (err) => err instanceof HttpError && err.status === 403,
    );
    const audit = await db.auditLog.findFirst({
      where: { targetId: nearOrder.order.id, actorId: outsider.id, action: "auth.cross_provider_denied", result: "deny" },
    });
    assert.ok(audit, "越权试探必须记录 AuditLog");
  } finally {
    await db.auditLog.deleteMany({ where: { actorId: { in: createdUserIds } } });
    if (createdBlockIds.length) await db.rentalBlock.deleteMany({ where: { id: { in: createdBlockIds } } });
    await db.job.deleteMany({ where: { type: { startsWith: "rental." } } });
    await db.propertyOrder.deleteMany({
      where: { OR: [{ id: { in: createdOrderIds } }, { userId: { in: createdUserIds } }] },
    });
    await db.message.deleteMany({ where: { conversation: { userId: { in: createdUserIds } } } });
    await db.conversation.deleteMany({ where: { userId: { in: createdUserIds } } });
    await db.user.deleteMany({ where: { id: { in: createdUserIds } } });
  }
});

test("微信带参二维码路由解析与企微/服务号多通道通知规格构建", () => {
  assert.deepEqual(parseWechatSceneKey("qrscene_rp:provider-yintan-haian"), {
    kind: "rental_provider",
    providerId: "provider-yintan-haian",
  });
  assert.deepEqual(parseWechatSceneKey("rp:provider-yintan-haian"), {
    kind: "rental_provider",
    providerId: "provider-yintan-haian",
  });
  assert.deepEqual(parseWechatSceneKey("rc:yintan"), { kind: "rental_city", cityId: "yintan" });
  assert.deepEqual(parseWechatSceneKey("qrscene_hc:shop_01"), { kind: "haircut_shop", shopId: "shop_01" });
  assert.equal(parseWechatSceneKey(""), null);
  assert.equal(parseWechatSceneKey("qrscene_unknown"), null);

  const sampleOrder = {
    id: "ord_1",
    orderNo: "RV261218ABCD",
    kind: "VIEWING" as const,
    intent: "SALE" as const,
    viewingMode: "IN_PERSON" as const,
    startAt: new Date("2026-12-20T02:00:00.000Z"),
    checkIn: null,
    checkOut: null,
    guests: 2,
    estPriceCents: null,
    remark: "带老人看采光",
    rejectReason: null,
    scopeKey: "provider:provider-yintan-haian",
    providerId: "provider-yintan-haian",
    staff: { name: "林顾问" },
    user: { openid: "wx_user_1", phone: "13800138000" },
    property: { title: "海景花园南北两居", community: { name: "海景花园" } },
    provider: {
      name: "银滩海岸置业",
      phone: "13911112222",
      wecomWebhook: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=demo",
    },
  };
  const urls = { baseUrl: "https://yintan.example.com", merchantUrl: "https://yintan.example.com/rental?m=ord_1&t=sig" };

  // 1. B 端提交：严格单通道 wecom，不带 openid / phone，文案含顾问名与脱敏手机
  const [submitted] = buildRentalNotifications("order_submitted", sampleOrder, urls, "138****8000");
  assert.equal(submitted.target, "merchant");
  assert.equal(submitted.channel, "wecom");
  assert.equal(submitted.to.wecomWebhook, sampleOrder.provider.wecomWebhook);
  assert.equal(submitted.to.openid, undefined);
  assert.equal(submitted.to.phone, undefined);
  assert.ok(submitted.message.detail.includes("138****8000"));
  assert.ok(submitted.message.detail.includes("林顾问"));
  assert.equal(submitted.message.url, urls.merchantUrl);

  // 2. C 端确认：严格单通道 wechat，不带 phone
  const [confirmed] = buildRentalNotifications("order_confirm", sampleOrder, urls, "138****8000");
  assert.equal(confirmed.target, "user");
  assert.equal(confirmed.channel, "wechat");
  assert.equal(confirmed.to.openid, "wx_user_1");
  assert.equal(confirmed.to.phone, undefined);
  assert.equal(confirmed.message.url, "https://yintan.example.com/rental?p=provider-yintan-haian");

  // 3. 客户取消 -> 仅企微群；商户取消 -> 仅 C 端微信模板
  const [userCanceled] = buildRentalNotifications("order_cancel", sampleOrder, urls, "138****8000", "user");
  assert.equal(userCanceled.target, "merchant");
  assert.equal(userCanceled.channel, "wecom");
  assert.equal(userCanceled.to.openid, undefined);
  assert.equal(userCanceled.to.phone, undefined);

  const [merchantCanceled] = buildRentalNotifications("order_cancel", sampleOrder, urls, "138****8000", "merchant");
  assert.equal(merchantCanceled.target, "user");
  assert.equal(merchantCanceled.channel, "wechat");
  assert.equal(merchantCanceled.to.openid, "wx_user_1");
  assert.equal(merchantCanceled.to.phone, undefined);

  // 4. 修改/补充备注 -> 白名单校验通过，仅企微群
  assert.equal(isValidRentalNotifyEvent("order_remark_updated"), true, "order_remark_updated 必须在 VALID_EVENTS 白名单内");
  assert.equal(isValidRentalNotifyEvent("unknown_event"), false);

  const [remarkUpdated] = buildRentalNotifications(
    "order_remark_updated",
    { ...sampleOrder, remark: "希望下午三点后看房" },
    urls,
  );
  assert.equal(remarkUpdated.target, "merchant");
  assert.equal(remarkUpdated.channel, "wecom");
  assert.equal(remarkUpdated.to.wecomWebhook, sampleOrder.provider.wecomWebhook);
  assert.ok(remarkUpdated.message.detail.includes("希望下午三点后看房"));

  // 5. 待确认超时释放 -> 双端（C 端 wechat + B 端 wecom）
  const expiredSpecs = buildRentalNotifications("order_expire", sampleOrder, urls, "138****8000");
  assert.equal(expiredSpecs.length, 2, "order_expire 应同时通知 C 端与 B 端");
  assert.equal(expiredSpecs[0].target, "user");
  assert.equal(expiredSpecs[0].channel, "wechat");
  assert.equal(expiredSpecs[0].to.openid, "wx_user_1");
  assert.equal(expiredSpecs[1].target, "merchant");
  assert.equal(expiredSpecs[1].channel, "wecom");
  assert.equal(expiredSpecs[1].to.wecomWebhook, sampleOrder.provider.wecomWebhook);

  // 6. P0-2: 租房单（STAY）已放开外部通知（严格单通道 wecom，标签为短租/旅居意向单）
  const staySpecs = buildRentalNotifications(
    "order_submitted",
    {
      ...sampleOrder,
      kind: "STAY" as const,
      checkIn: new Date("2027-01-10T00:00:00.000Z"),
      checkOut: new Date("2027-01-17T00:00:00.000Z"),
      estPriceCents: 140000,
    },
    urls,
    "138****8000",
    undefined,
    { briefingLine: "短租/旅居/2居 · 对比过1套" },
  );
  assert.equal(staySpecs.length, 1, "STAY 订单提交应通知 B 端");
  assert.equal(staySpecs[0].channel, "wecom");
  assert.ok(staySpecs[0].message.title.includes("短租/旅居意向单"));
  assert.ok(staySpecs[0].message.detail.includes("2027-01-10 至 2027-01-17（7 晚）"));
  assert.ok(staySpecs[0].message.detail.includes("简报：短租/旅居/2居 · 对比过1套"));

  // 6b. P0-2: 无企微 Webhook 时回退个人微信 openid（提交推 OWNER+STAFF 去重，已接单后只推跟进人，无跟进人推 OWNER）
  const noWecomOrder = {
    ...sampleOrder,
    handledByMemberId: "m_staff_1",
    provider: { ...sampleOrder.provider, wecomWebhook: null },
  };
  const targets = [
    { memberId: "m_owner", role: "OWNER" as const, openid: "wx_owner" },
    { memberId: "m_staff_1", role: "STAFF" as const, openid: "wx_staff_1" },
    { memberId: "m_staff_dup", role: "STAFF" as const, openid: "wx_owner" },
  ];
  const wxSubmitted = buildRentalNotifications("order_submitted", noWecomOrder, urls, "138****8000", undefined, {
    merchantTargets: targets,
  });
  assert.equal(wxSubmitted.length, 2, "无企微时待确认单应推给去重后的 OWNER+STAFF");
  assert.ok(wxSubmitted.every((s) => s.channel === "wechat"));

  const wxRemarkHandled = buildRentalNotifications("order_remark_updated", noWecomOrder, urls, "138****8000", "user", {
    merchantTargets: targets,
  });
  assert.equal(wxRemarkHandled.length, 1, "已接单后备注变更仅推跟进人");
  assert.equal(wxRemarkHandled[0].to.openid, "wx_staff_1");

  const wxRemarkUnassigned = buildRentalNotifications(
    "order_remark_updated",
    { ...noWecomOrder, handledByMemberId: null },
    urls,
    "138****8000",
    "user",
    { merchantTargets: targets },
  );
  assert.equal(wxRemarkUnassigned.length, 1, "未接单时备注变更推 OWNER");
  assert.equal(wxRemarkUnassigned[0].to.openid, "wx_owner");

  // 7. 看房前 2 小时双向提醒：C 端严格 wechat，B 端严格 wecom（含顾问姓名）
  const remindSpec = buildViewingRemindNotifications(sampleOrder, urls, "138****8000");
  assert.equal(remindSpec.user.channel, "wechat");
  assert.equal(remindSpec.user.to.openid, "wx_user_1");
  assert.equal(remindSpec.user.to.phone, undefined);
  assert.ok(remindSpec.user.message.title.includes("2 小时提醒"));
  assert.equal(remindSpec.merchant.channel, "wecom");
  assert.equal(remindSpec.merchant.to.wecomWebhook, sampleOrder.provider.wecomWebhook);
  assert.equal(remindSpec.merchant.to.openid, undefined);
  assert.equal(remindSpec.merchant.to.phone, undefined);
  assert.ok(remindSpec.merchant.message.detail.includes("林顾问"));
  assert.ok(remindSpec.merchant.message.detail.includes("138****8000"));
});

test("P0-1 客户 AI 跟进简报 & P0-3 城市画像兜底", () => {
  const briefing = buildRuleOrderBriefing({
    kind: "VIEWING",
    intent: "SALE",
    viewingMode: "VIDEO",
    propertyTitle: "海景花园南北两居",
    communityName: "海景花园",
    guests: 2,
    remark: "带父母看电梯",
    preferences: { maxBudgetWan: 30, bedrooms: 2, hasElevator: true, hasCentralHeating: true },
    comparedTitles: ["阳光海岸精装两居"],
    userMessages: ["想找电梯两居给父母过冬"],
  });
  assert.equal(briefing.source, "rule");
  assert.ok(briefing.tags.includes("买卖看房"));
  assert.ok(briefing.tags.includes("视频带看"));
  assert.ok(briefing.tags.includes("预算≤30万"));
  assert.ok(briefing.summary.includes("阳光海岸精装两居"));
  assert.ok(briefing.opener.includes("供暖"));
  assert.ok(formatBriefingNotifyLine(briefing).includes("对比过1套"));
  assert.ok(parseOrderAiBriefing(briefing));
  assert.equal(parseOrderAiBriefing({ invalid: true }), undefined);

  const yintan = getRentalCityProfile("yintan");
  assert.equal(yintan.showBeachDistance, true);
  assert.equal(yintan.showCentralHeating, true);
  assert.ok(yintan.quickLabels.compare_buy.includes("海景"));

  const liuhe = getRentalCityProfile("taicang-liuhe");
  assert.equal(liuhe.showBeachDistance, false);
  assert.equal(liuhe.showCentralHeating, false);
  assert.ok(!liuhe.welcomeSale.includes("海景"));
  assert.ok(!liuhe.defaultSuggestions.some((s) => s.includes("海景") || s.includes("供暖")));
});

test("P0-4 单套房深链与朋友圈文案 & P0-5 埋点归因工具函数", () => {
  const path = buildPropertySharePath("provider-yintan-haian", "prop_123");
  assert.equal(path, "/rental?p=provider-yintan-haian&prop=prop_123");
  assert.equal(appendTrafficSource("https://app.example.com/rental?p=p1&prop=x", "pyq"), "https://app.example.com/rental?p=p1&prop=x&src=pyq");

  const copy = buildMomentsCopy(
    {
      id: "prop_123",
      providerId: "provider-yintan-haian",
      title: "海景花园南北两居",
      communityName: "海景花园",
      layout: "两室一厅",
      areaSqm: 78,
      hasVideo: true,
      saleEnabled: true,
      saleListPriceWan: 24.8,
      rentEnabled: true,
      rentBaseDailyYuan: 180,
    },
    "https://app.example.com/rental?p=provider-yintan-haian&prop=prop_123",
  );
  assert.ok(copy.includes("海景花园南北两居"));
  assert.ok(copy.includes("售 24.8 万"));
  assert.ok(copy.includes("租 ¥180/晚起"));
  assert.ok(copy.includes("含实拍视频"));
  assert.ok(copy.includes("src=pyq"));

  assert.equal(normalizeTrafficSource("douyin"), "dy");
  assert.equal(normalizeTrafficSource("XHS"), "xhs");
  assert.equal(normalizeTrafficSource("channels"), "sph");
  assert.equal(normalizeTrafficSource("moments"), "pyq");
  assert.equal(normalizeTrafficSource("unknown-ad"), "other");
  assert.equal(normalizeTrafficSource(""), undefined);

  assert.equal(eventActorKey("usr_1", "1.2.3.4"), "u:usr_1");
  const anonKey = eventActorKey(null, "1.2.3.4");
  assert.ok(anonKey.startsWith("a:") && anonKey.length === 18);
  assert.ok(!anonKey.includes("1.2.3.4"));

  const now = new Date("2027-01-01T15:30:00.000Z"); // 上海时间 23:30
  assert.equal(isOffHoursSh(now), true);
  assert.equal(isOffHoursSh(new Date("2027-01-01T02:30:00.000Z")), false); // 上海时间 10:30
  assert.equal(bucket30m(now), bucket30m(new Date("2027-01-01T15:45:00.000Z")));
  assert.equal(bucket2h(now), bucket2h(new Date("2027-01-01T14:15:00.000Z")));
});

test("D: ASR 房产同音纠错与小区别名容错 + A: 购房成本确定性粗算", () => {
  assert.equal(normalizeAsrRealEstateText("全款12.8万布停二楼两居，全民通透"), "全款12.8万步梯二楼两居，全明通透");
  assert.equal(normalizeAsrRealEstateText("不提2楼好楼层"), "步梯2楼好楼层");

  const comms = [
    { id: "comm-shanshui", name: "山水嘉苑", districtId: "d1", districtName: "东区", aliases: ["东区山水嘉苑"] },
    { id: "comm-haijing", name: "海景花园", districtId: "d2", districtName: "西区", aliases: [] },
  ];
  assert.equal(matchCommunityByFuzzyName("山水佳苑", comms)?.id, "comm-shanshui");
  assert.equal(matchCommunityByFuzzyName("东区山水嘉苑", comms)?.id, "comm-shanshui");
  assert.equal(matchCommunityByFuzzyName("完全不相关小区", comms), null);

  const q1 = estimatePurchaseCost({ listPriceWan: 30, areaSqm: 80, firstHome: true, loanType: "COMMERCIAL" });
  assert.equal(q1.downPaymentWan, 6);
  assert.equal(q1.loanPrincipalWan, 24);
  assert.equal(q1.deedTaxRatePct, 1);
  assert.equal(q1.deedTaxYuan, 3000);
  assert.ok(q1.monthlyPaymentYuan > 1300 && q1.monthlyPaymentYuan < 1400);
  assert.ok((factsFromPurchaseCost(q1).amountsCents?.length ?? 0) >= 6);

  const qCash = estimatePurchaseCost({ listPriceWan: 12.8, areaSqm: 65, loanType: "CASH" });
  assert.equal(qCash.downPaymentWan, 12.8);
  assert.equal(qCash.loanPrincipalWan, 0);
  assert.equal(qCash.monthlyPaymentYuan, 0);
  assert.equal(qCash.deedTaxYuan, 1280);
});

test("看房前 2 小时双向提醒：确认入队、仅 CONFIRMED 发送、取消清理任务", async () => {
  const sampleProp = await db.property.findFirst({
    where: { active: true },
    select: { id: true, providerId: true },
  });
  const sampleStaff = sampleProp
    ? await db.viewingStaff.findFirst({
        where: { providerId: sampleProp.providerId, active: true },
        select: { id: true },
      })
    : null;
  assert.ok(sampleProp && sampleStaff, "需有种子房源与带看顾问");

  const user = await db.user.create({ data: { nickname: "提醒测试用户" } });
  const startAt = new Date(Date.now() + 26 * 3600_000);
  const endAt = new Date(startAt.getTime() + 3600_000);
  const order = await db.propertyOrder.create({
    data: {
      orderNo: `RM${Date.now().toString().slice(-6)}`,
      userId: user.id,
      providerId: sampleProp.providerId,
      propertyId: sampleProp.id,
      staffId: sampleStaff.id,
      kind: "VIEWING",
      intent: "SALE",
      viewingMode: "IN_PERSON",
      status: "PENDING",
      startAt,
      endAt,
      idempotencyKey: `idem_remind_${Date.now()}`,
    },
  });

  try {
    // 未确认时不发送提醒
    const skipped = await notifyViewingReminder(order.id);
    assert.deepEqual(skipped, { sent: false, reason: "not_eligible" });

    // 确认后应入队 rental.remind_viewing，且 runAt = startAt - 2h
    await transitionPropertyOrder({ orderId: order.id, action: "confirm", actor: "merchant" });
    const remindJobs = await db.job.findMany({
      where: {
        type: "rental.remind_viewing",
        status: "QUEUED",
      },
      select: { id: true, payload: true, runAt: true },
    });
    const job = remindJobs.find((j) => (j.payload as { orderId?: string })?.orderId === order.id);
    assert.ok(job, "确认未来看房单后应入队 rental.remind_viewing");
    assert.equal(job.runAt.getTime(), startAt.getTime() - 2 * 3600_000);

    // 实际执行双向提醒，应写入 C 端站内提示并产生 2 条 NotifyLog（user + merchant）
    const sent = await notifyViewingReminder(order.id);
    assert.deepEqual(sent, { sent: true });
    const logs = await db.notifyLog.findMany({
      where: { event: { in: ["rental.viewing_remind.user", "rental.viewing_remind.merchant"] }, content: { contains: order.orderNo } },
      select: { event: true, channel: true },
    });
    assert.equal(logs.length, 2, "应同时记录 user 与 merchant 两条提醒投递日志");
    assert.ok(logs.every((l) => l.channel !== "sms"), "看房提醒绝不能回退发送短信");

    // 取消订单后应自动撤销尚未执行的 rental.remind_viewing 任务
    await transitionPropertyOrder({ orderId: order.id, action: "cancel", actor: "user" });
    const afterCancel = await db.job.findUnique({ where: { id: job.id }, select: { status: true } });
    assert.equal(afterCancel?.status, "CANCELLED", "取消订单后应撤销 remind_viewing 任务");
  } finally {
    await db.notifyLog.deleteMany({ where: { content: { contains: order.orderNo } } });
    await db.job.deleteMany({ where: { payload: { path: ["orderId"], equals: order.id } } });
    await db.propertyOrderEvent.deleteMany({ where: { orderId: order.id } });
    await db.propertyOrder.deleteMany({ where: { id: order.id } });
    const convs = await db.conversation.findMany({ where: { userId: user.id }, select: { id: true } });
    if (convs.length) {
      await db.message.deleteMany({ where: { conversationId: { in: convs.map((c) => c.id) } } });
      await db.conversation.deleteMany({ where: { id: { in: convs.map((c) => c.id) } } });
    }
    await db.user.deleteMany({ where: { id: user.id } });
  }
});

test("已提交订单补充备注：真实落库、写事件、发通知、拦截越权与终态订单", async () => {
  const { updateMyPropertyOrderRemark } = await import("../src/scenes/rental/domain/order");
  const { HttpError } = await import("../src/core/http");
  const prop = await db.property.findFirst({
    where: { active: true },
    select: { id: true, providerId: true },
  });
  assert.ok(prop, "需有种子房源");

  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`.toUpperCase();
  const user = await db.user.create({ data: { nickname: "remark-test-user" } });
  const baseOrder = await db.propertyOrder.create({
    data: {
      orderNo: `RM_T_${suffix}`,
      kind: "VIEWING",
      intent: "RENT",
      status: "PENDING",
      userId: user.id,
      providerId: prop.providerId,
      propertyId: prop.id,
      remark: "初始备注",
      idempotencyKey: `test-remark-pending-${suffix}`,
    },
    select: { id: true, orderNo: true, userId: true, providerId: true, remark: true },
  });
  const completedOrder = await db.propertyOrder.create({
    data: {
      orderNo: `RM_C_${suffix}`,
      kind: "VIEWING",
      intent: "RENT",
      status: "COMPLETED",
      userId: user.id,
      providerId: prop.providerId,
      propertyId: prop.id,
      idempotencyKey: `test-remark-completed-${suffix}`,
    },
    select: { id: true, userId: true, orderNo: true },
  });

  const nextRemark = "测试补充备注-靠近电梯";
  const createdEventIds: string[] = [];
  const beforeJobs = await db.job.findMany({
    where: { type: "rental.notify" },
    select: { id: true },
  });
  const beforeJobIds = new Set(beforeJobs.map((j) => j.id));

  try {
    const res = await updateMyPropertyOrderRemark({
      userId: baseOrder.userId,
      orderNo: baseOrder.orderNo,
      providerId: baseOrder.providerId,
      remark: `  ${nextRemark}  `,
    });
    assert.equal(res.order.remark, nextRemark);

    const persisted = await db.propertyOrder.findUniqueOrThrow({ where: { id: baseOrder.id } });
    assert.equal(persisted.remark, nextRemark);

    const ev = await db.propertyOrderEvent.findFirst({
      where: { orderId: baseOrder.id, note: `用户更新备注：${nextRemark}` },
    });
    assert.ok(ev);
    createdEventIds.push(ev.id);

    const jobsAfter = await db.job.findMany({
      where: { type: "rental.notify" },
      select: { id: true, payload: true },
    });
    const newJob = jobsAfter.find(
      (j) =>
        !beforeJobIds.has(j.id) &&
        typeof j.payload === "object" &&
        j.payload !== null &&
        (j.payload as { event?: string; orderId?: string }).event === "order_remark_updated" &&
        (j.payload as { event?: string; orderId?: string }).orderId === baseOrder.id,
    );
    assert.ok(newJob, "应入队 order_remark_updated 通知任务");
    await db.job.delete({ where: { id: newJob.id } });

    await assert.rejects(
      () =>
        updateMyPropertyOrderRemark({
          userId: "someone-else-user",
          orderNo: baseOrder.orderNo,
          remark: "越权备注",
        }),
      (err) => err instanceof HttpError && err.status === 404,
    );

    await assert.rejects(
      () =>
        updateMyPropertyOrderRemark({
          userId: completedOrder.userId,
          orderNo: completedOrder.orderNo,
          remark: "终态备注",
        }),
      (err) => err instanceof HttpError && err.status === 409,
    );
  } finally {
    if (createdEventIds.length) {
      await db.propertyOrderEvent.deleteMany({ where: { id: { in: createdEventIds } } });
    }
    await db.propertyOrderEvent.deleteMany({ where: { orderId: { in: [baseOrder.id, completedOrder.id] } } });
    await db.propertyOrder.deleteMany({ where: { id: { in: [baseOrder.id, completedOrder.id] } } });
    await db.user.delete({ where: { id: user.id } });
  }
});

test("parseRemarkFastPath：精确拦截加/改备注直出，避免 LLM 漏调工具与幻觉", () => {
  assert.deepEqual(parseRemarkFastPath("加备注：晚10分钟到"), { orderNo: undefined, remark: "晚10分钟到" });
  assert.deepEqual(parseRemarkFastPath("补充备注: 带老人一起看采光"), { orderNo: undefined, remark: "带老人一起看采光" });
  assert.deepEqual(parseRemarkFastPath("改备注 下午三点到"), { orderNo: undefined, remark: "下午三点到" });
  assert.deepEqual(parseRemarkFastPath("备注：门口集合"), { orderNo: undefined, remark: "门口集合" });
  assert.deepEqual(parseRemarkFastPath("给#RV261225963E加备注：晚10分钟到"), {
    orderNo: "RV261225963E",
    remark: "晚10分钟到",
  });
  assert.equal(parseRemarkFastPath("加备注吗"), null);
  assert.equal(parseRemarkFastPath("帮我推荐海景两房"), null);
});

