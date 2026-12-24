import "dotenv/config";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { CardHandlers } from "../src/components/cards/types";
import { db } from "../src/core/db";
import { mergeKnowledgeSourcesCards } from "../src/core/cards";
import { buildMapNavLinks, formatLocationAddress, isValidGeoPoint } from "../src/core/map";
import { ShopCard } from "../src/scenes/haircut/ui/ShopCard";
import type { PropertyDetailView, RentalOrderView } from "../src/scenes/rental/cards";
import { buildCommunityGuide } from "../src/scenes/rental/domain/community";
import { summarizeSelectedComparison } from "../src/scenes/rental/domain/compare-summary";
import { isMerchantInfoQuery, tryRentalFastPath } from "../src/scenes/rental/fallback";
import { buildRentalPromptParts } from "../src/scenes/rental/prompt";
import { signRentalBind, verifyRentalBind } from "../src/scenes/rental/domain/tokens";
import { getPropertyDetailById, queryRentalListings } from "../src/scenes/rental/domain/discovery";
import { parseGeoBundle } from "../src/scenes/rental/domain/geo-sync";
import { buildHandledOrdersWhere, canNavigateOrder, orderFullInclude, toRentalOrderView } from "../src/scenes/rental/domain/order";
import { transitionPropertyOrder } from "../src/scenes/rental/workflow";
import { RentalOrderStatusCard } from "../src/scenes/rental/ui/OrderCards";
import { PropertyDetailCard } from "../src/scenes/rental/ui/PropertyCards";

const stubHandlers: CardHandlers = {
  bootstrap: null,
  busy: false,
  sendText() {},
  sendAction() {},
  onCommitted() {},
  refresh() {},
  navigate() {},
};

test("core/map: 坐标校验、地址兜底与三大 GCJ-02 地图 URI", () => {
  assert.equal(isValidGeoPoint(36.7912, 121.6285), true);
  assert.equal(isValidGeoPoint(0, 0), false);
  assert.equal(isValidGeoPoint(Number.NaN, 121.6), false);
  assert.equal(isValidGeoPoint(95, 121.6), false);
  assert.equal(isValidGeoPoint(36.7, 190), false);
  assert.equal(isValidGeoPoint(null, 121.6), false);
  assert.equal(isValidGeoPoint(36.7, undefined), false);

  assert.equal(
    formatLocationAddress({
      cityName: "乳山银滩",
      districtName: "银滩西区",
      communityName: "海景花园",
      address: "  银滩西区银金大道88号  ",
    }),
    "银滩西区银金大道88号",
  );
  assert.equal(
    formatLocationAddress({
      cityName: "乳山银滩",
      districtName: "银滩西区",
      communityName: "海景花园",
      address: "",
    }),
    "乳山银滩 · 银滩西区 · 海景花园",
  );

  const links = buildMapNavLinks({
    name: "海景花园",
    address: "银滩西区（近早市）",
    lat: 36.7912,
    lng: 121.6285,
  });
  assert.match(links.amap, /uri\.amap\.com\/marker\?position=121\.6285,36\.7912/);
  assert.match(links.amap, /coordinate=gaode/);
  assert.match(links.tencent, /apis\.map\.qq\.com\/uri\/v1\/marker\?marker=coord:36\.7912,121\.6285/);
  assert.match(links.baidu, /api\.map\.baidu\.com\/marker\?location=36\.7912,121\.6285/);
  assert.match(links.baidu, /coord_type=gcj02/);
  assert.ok(links.amap.includes(encodeURIComponent("海景花园")));
  assert.ok(links.tencent.includes(encodeURIComponent("银滩西区（近早市）")));
});

test("canNavigateOrder: 仅在实地看房/短租且进行中状态返回 true", () => {
  const active = ["PENDING", "CONFIRMED", "CHECKED_IN"] as const;
  const closed = ["COMPLETED", "REJECTED", "EXPIRED", "CANCELLED"] as const;

  for (const s of active) {
    assert.equal(canNavigateOrder("VIEWING", "IN_PERSON", s), true, `VIEWING IN_PERSON ${s}`);
    assert.equal(canNavigateOrder("STAY", null, s), true, `STAY ${s}`);
    assert.equal(canNavigateOrder("VIEWING", "VIDEO", s), false, `VIEWING VIDEO ${s}`);
  }
  for (const s of closed) {
    assert.equal(canNavigateOrder("VIEWING", "IN_PERSON", s), false, `VIEWING IN_PERSON ${s}`);
    assert.equal(canNavigateOrder("STAY", null, s), false, `STAY ${s}`);
  }
});

test("parseGeoBundle: 支持可选 address 字段并校验 yintan.json 占位坐标清零", () => {
  const raw = JSON.parse(readFileSync(path.resolve("data/geo/yintan.json"), "utf8"));
  const bundle = parseGeoBundle(raw, "yintan");
  assert.ok(bundle.communities.length >= 6);
  const shanshui = bundle.communities.find((c) => c.id === "comm-shanshui-jiayuan");
  const shenlan = bundle.communities.find((c) => c.id === "comm-shenlan-xiaochen");
  assert.equal(shanshui?.lat, 0);
  assert.equal(shanshui?.lng, 0);
  assert.equal(shenlan?.lat, 0);
  assert.equal(shenlan?.lng, 0);
  const haijing = bundle.communities.find((c) => c.id === "comm-haijing-huayuan");
  assert.ok(haijing?.address && haijing.address.length > 0);
  assert.equal(isValidGeoPoint(haijing?.lat, haijing?.lng), true);

  const minimal = parseGeoBundle({
    city: { id: "demo", name: "测试城" },
    districts: [{ id: "d1", name: "一区" }],
    communities: [{ id: "c1", districtId: "d1", name: "测试小区", lat: 30, lng: 120 }],
  });
  assert.equal(minimal.communities[0].address, "");
});

test("卡片渲染: PropertyDetailCard / RentalOrderStatusCard / ShopCard", () => {
  const baseDetail: PropertyDetailView = {
    id: "p1",
    providerId: "prov1",
    providerName: "阳光置业",
    cityId: "yintan",
    districtName: "银滩西区",
    communityId: "comm-haijing-huayuan",
    communityName: "海景花园",
    hasCentralHeating: true,
    beachDistanceM: 450,
    title: "南北通透精装两居",
    subtitle: "拎包入住",
    layout: "2室1厅",
    bedrooms: 2,
    areaSqm: 78,
    floorInfo: "中层",
    hasElevator: true,
    orientation: "朝南",
    seaView: false,
    maxGuests: 4,
    highlights: ["集中供暖"],
    coverUrl: "/api/placeholder?text=p1",
    hasVideo: false,
    saleEnabled: true,
    salePriceText: "32万",
    rentEnabled: true,
    rentDailyFromText: "¥150/晚起",
    amenities: ["空调"],
    description: "好房描述",
    communityTags: ["市政集中供暖", "步行5分钟早市", "近医院"],
    elevatorNote: "小高层全电梯入户",
    buildYear: 2016,
    communityAddress: "乳山市银滩旅游度假区西区（近西区早市）",
    communityLat: 36.7912,
    communityLng: 121.6285,
    sameCommunityCount: 1,
    media: [],
    unitCount: 1,
  };

  const htmlSingle = renderToStaticMarkup(
    createElement(PropertyDetailCard, { card: { type: "property_detail", property: baseDetail }, h: stubHandlers }),
  );
  assert.ok(htmlSingle.includes("建于 2016 年"));
  assert.ok(htmlSingle.includes("小高层全电梯入户"));
  assert.ok(htmlSingle.includes("步行5分钟早市"));
  assert.ok(htmlSingle.includes("导航"));
  assert.ok(htmlSingle.includes("小区配套与攻略"));
  assert.ok(!htmlSingle.includes("本小区房源"));

  const htmlWithMultiple = renderToStaticMarkup(
    createElement(PropertyDetailCard, {
      card: { type: "property_detail", property: { ...baseDetail, sameCommunityCount: 3 } },
      h: stubHandlers,
    }),
  );
  assert.ok(htmlWithMultiple.includes("本小区房源（3 套）"));

  const baseOrder: RentalOrderView = {
    id: "o1",
    orderNo: "RV261224ABCD",
    kind: "VIEWING",
    intent: "SALE",
    status: "CONFIRMED",
    statusText: "已确认",
    propertyId: "p1",
    propertyTitle: "南北通透精装两居",
    communityName: "海景花园",
    coverUrl: "/api/placeholder?text=o1",
    providerId: "prov1",
    providerName: "阳光置业",
    providerPhone: "13800138000",
    viewingMode: "IN_PERSON",
    scheduleText: "12月25日 10:00 · 实地看房",
    guests: 2,
    canCancel: true,
    communityAddress: "乳山市银滩旅游度假区西区",
    communityLat: 36.7912,
    communityLng: 121.6285,
    canNavigate: true,
  };

  const htmlOnsite = renderToStaticMarkup(
    createElement(RentalOrderStatusCard, { card: { type: "rental_order_status", order: baseOrder }, h: stubHandlers }),
  );
  assert.ok(htmlOnsite.includes("一键导航"));
  assert.ok(htmlOnsite.includes("联系顾问"));
  assert.ok(htmlOnsite.includes("取消意向单"));

  const htmlVideo = renderToStaticMarkup(
    createElement(RentalOrderStatusCard, {
      card: {
        type: "rental_order_status",
        order: { ...baseOrder, viewingMode: "VIDEO", canNavigate: false },
      },
      h: stubHandlers,
    }),
  );
  assert.ok(!htmlVideo.includes("一键导航"));

  const htmlShop = renderToStaticMarkup(
    createElement(ShopCard, {
      card: {
        type: "shop",
        shop: {
          name: "银滩理发店",
          address: "银滩西区海边路1号",
          lat: 36.79,
          lng: 121.62,
          phone: "13800138001",
          hoursText: "09:00-21:00",
        },
      },
    }),
  );
  assert.ok(htmlShop.includes("一键导航"));
  assert.ok(htmlShop.includes("一键拨号"));
});

test("DB 集成: 同小区隔离计数、房源库 communityId 筛选、community_guide 与订单导航字段", async () => {
  const tag = `tcomm-${Date.now()}`;
  const cityId = `${tag}-city`;
  const distId = `${tag}-dist`;
  const commA = `${tag}-ca`;
  const commB = `${tag}-cb`;
  const provA = `${tag}-pa`;
  const provB = `${tag}-pb`;

  try {
    await db.city.create({ data: { id: cityId, name: "测试城", active: true } });
    await db.district.create({ data: { id: distId, cityId, name: "测试区", sort: 1 } });
    await db.community.createMany({
      data: [
        {
          id: commA,
          cityId,
          districtId: distId,
          name: "测试海景苑",
          aliases: ["海景苑别名"],
          address: "测试大道10号",
          lat: 36.8,
          lng: 121.6,
          hasCentralHeating: true,
          beachDistanceM: 300,
          buildYear: 2019,
          elevatorNote: "双电梯",
          tags: ["近早市", "集中供暖"],
        },
        {
          id: commB,
          cityId,
          districtId: distId,
          name: "无房空小区",
          address: "",
          lat: 0,
          lng: 0,
          beachDistanceM: 800,
          tags: [],
        },
      ],
    });
    await db.provider.createMany({
      data: [
        { id: provA, sceneId: "rental", cityId, name: "商户A", status: "ACTIVE" },
        { id: provB, sceneId: "rental", cityId, name: "商户B", status: "ACTIVE" },
      ],
    });

    const pA1 = await db.property.create({
      data: {
        providerId: provA,
        cityId,
        districtId: distId,
        communityId: commA,
        title: "A店1号(仅售)",
        layout: "2室1厅",
        bedrooms: 2,
        areaSqm: 70,
        description: "desc",
        coverPosterKey: "x.jpg",
        saleEnabled: true,
        rentEnabled: false,
        saleConfig: { listPriceWan: 30 },
        active: true,
      },
    });
    await db.property.create({
      data: {
        providerId: provA,
        cityId,
        districtId: distId,
        communityId: commA,
        title: "A店2号(仅租)",
        layout: "1室1厅",
        bedrooms: 1,
        areaSqm: 45,
        description: "desc",
        coverPosterKey: "y.jpg",
        saleEnabled: false,
        rentEnabled: true,
        rentConfig: { baseDailyCents: 15000, minStayDays: 2, depositCents: 30000, durationDiscounts: [] },
        active: true,
      },
    });
    await db.property.create({
      data: {
        providerId: provB,
        cityId,
        districtId: distId,
        communityId: commA,
        title: "B店1号(同小区)",
        layout: "3室1厅",
        bedrooms: 3,
        areaSqm: 98,
        description: "desc",
        coverPosterKey: "z.jpg",
        saleEnabled: true,
        rentEnabled: false,
        saleConfig: { listPriceWan: 50 },
        active: true,
      },
    });

    // 1. 私域态本小区房源总数只计 A 店自己的（2 套：A店1号仅售 + A店2号仅租），不泄露 B 店
    const detailPrivate = await getPropertyDetailById({ propertyId: pA1.id, cityId, scopeProviderId: provA });
    assert.ok(detailPrivate);
    assert.equal(detailPrivate.detail.buildYear, 2019);
    assert.equal(detailPrivate.detail.communityAddress, "测试大道10号");
    assert.equal(detailPrivate.detail.communityLat, 36.8);
    assert.equal(detailPrivate.detail.sameCommunityCount, 2);

    // 聚合态可见全部 3 套（A店1号 + A店2号 + B店1号）
    const detailAgg = await getPropertyDetailById({ propertyId: pA1.id, cityId });
    assert.equal(detailAgg?.detail.sameCommunityCount, 3);

    // 2. 房源库按 communityId 筛选总数与详情卡 sameCommunityCount 严格一致
    const listPrivate = await queryRentalListings({ cityId, scopeProviderId: provA, intent: "ALL", communityId: commA });
    assert.equal(listPrivate.total, detailPrivate.detail.sameCommunityCount);
    assert.equal(listPrivate.communities.length, 1);
    assert.equal(listPrivate.communities[0].id, commA);
    assert.equal(listPrivate.communities[0].count, 2);

    const listAgg = await queryRentalListings({ cityId, intent: "ALL", communityId: commA });
    assert.equal(listAgg.total, detailAgg?.detail.sameCommunityCount);
    assert.equal(listAgg.communities[0].count, 3);

    // 3. community_guide 跨城拦截与无切片回退结构化档案（不混入其他小区）
    const crossCity = await buildCommunityGuide({ cityId: "other-city", communityId: commA });
    assert.equal(crossCity.found, false);

    const guideFallback = await buildCommunityGuide({ cityId, communityId: commA });
    assert.equal(guideFallback.found, true);
    assert.ok(guideFallback.text.includes("2019年建成"));
    assert.ok(guideFallback.text.includes("双电梯"));
    assert.equal(guideFallback.sourcesCard, undefined);

    // 真实 yintan 知识库验证（无 communityId frontmatter 也能命中「海景花园」）
    const realGuide = await buildCommunityGuide({ cityId: "yintan", communityId: "comm-haijing-huayuan" });
    assert.equal(realGuide.found, true);
    assert.ok(realGuide.sourcesCard?.sources.some((s) => (s.heading ?? "").includes("海景花园") || s.excerpt.includes("海景花园")));

    // 4. RentalOrderView 导航字段与显隐计算
    const user = await db.user.create({ data: { nickname: tag } });
    const order = await db.propertyOrder.create({
      data: {
        orderNo: `RV${Date.now().toString().slice(-8)}`,
        kind: "VIEWING",
        intent: "SALE",
        status: "CONFIRMED",
        userId: user.id,
        providerId: provA,
        propertyId: pA1.id,
        viewingMode: "IN_PERSON",
        startAt: new Date(Date.now() + 86400_000),
        endAt: new Date(Date.now() + 90000_000),
        idempotencyKey: `${tag}-idem`,
      },
      include: orderFullInclude,
    });
    const orderView = toRentalOrderView(order);
    assert.equal(orderView.canNavigate, true);
    assert.equal(orderView.communityAddress, "测试大道10号");
    assert.equal(orderView.communityLat, 36.8);
    assert.equal(orderView.communityLng, 121.6);

    await db.propertyOrder.delete({ where: { id: order.id } });
    await db.user.delete({ where: { id: user.id } });
  } finally {
    await db.property.deleteMany({ where: { cityId } });
    await db.provider.deleteMany({ where: { id: { in: [provA, provB] } } });
    await db.community.deleteMany({ where: { cityId } });
    await db.district.deleteMany({ where: { cityId } });
    await db.city.deleteMany({ where: { id: cityId } });
  }
});

test("mergeKnowledgeSourcesCards: 合并多张参考资料卡并按 (title, heading) 去重", () => {
  const merged = mergeKnowledgeSourcesCards([
    { type: "property_comparison", id: "cmp" },
    {
      type: "knowledge_sources",
      query: "q1",
      sources: [
        { title: "小区档案", heading: "海景花园", excerpt: "e1" },
        { title: "小区档案", heading: "阳光海岸", excerpt: "e2" },
      ],
    },
    { type: "notice", text: "ok" },
    {
      type: "knowledge_sources",
      query: "q2",
      sources: [
        { title: "小区档案", heading: "海景花园", excerpt: "e1-dup" },
        { title: "西区指南", heading: "早市", excerpt: "e3" },
      ],
    },
  ]);

  assert.equal(merged.length, 3);
  assert.deepEqual(
    merged.map((c) => c.type),
    ["property_comparison", "knowledge_sources", "notice"],
  );
  const ks = merged[1] as { sources: { title: string; heading?: string }[] };
  assert.deepEqual(
    ks.sources.map((s) => `${s.title}:${s.heading}`),
    ["小区档案:海景花园", "小区档案:阳光海岸", "西区指南:早市"],
  );
});

test("summarizeSelectedComparison: 参考资料仅保留所选小区，不混入无关小区", async () => {
  const res = await summarizeSelectedComparison({
    propertyIds: ["prop-hj-2b-warm", "prop-yg-2b-seaview", "prop-yh-2b-apt"],
    cityId: "yintan",
    intent: "RENT",
    stayDays: 7,
    userId: "test-user-compare-ks",
    consumeAiQuota: async () => false,
  });
  const headings = (res.sourcesCard?.sources ?? []).map((s) => s.heading ?? "");
  assert.ok(headings.length > 0);
  assert.ok(
    headings.every((h) => h.includes("海景花园") || h.includes("阳光海岸") || h.includes("悦海公馆")),
    `不应混入无关小区切片，实际: ${headings.join(" | ")}`,
  );
  assert.ok(!headings.some((h) => h.includes("蔚蓝湾")));

  const noKb = await summarizeSelectedComparison({
    propertyIds: ["prop_drf_cmy0bgzv30027ulsbaxyeiqzk", "prop_drf_cmxytalse0001l3sbeohcvif4"],
    cityId: "yintan",
    intent: "SALE",
    userId: "test-user-compare-ks",
    consumeAiQuota: async () => false,
  });
  assert.equal(noKb.sourcesCard, undefined);
});

test("merchant info: 私域直出准确商家名/电话/有效顾问，过滤停用顾问，聚合态不触发", async () => {
  for (const q of ["商家名", "商家电话", "房产顾问", "顾问", "电话", "联系电话", "带看顾问", "怎么联系商家", "AI", "谁是AI", "你是谁", "数字分身"]) {
    assert.equal(isMerchantInfoQuery(q), true, `应命中: ${q}`);
  }
  for (const q of ["推荐两居海景房", "帮我对比两居并约顾问看房", "预约明天10点看房", "查一下空房"]) {
    assert.equal(isMerchantInfoQuery(q), false, `不应拦截: ${q}`);
  }

  const tag = `tminfo-${Date.now()}`;
  const providerId = `${tag}-p`;
  try {
    await db.provider.create({
      data: {
        id: providerId,
        sceneId: "rental",
        cityId: "yintan",
        name: "测试金牌置业",
        phone: "13900008888",
        status: "ACTIVE",
      },
    });
    await db.viewingStaff.createMany({
      data: [
        { id: `${tag}-s-oldest`, providerId, name: "林顾问（最早）", openHours: [], active: true, createdAt: new Date("2026-12-01T00:00:00Z") },
        { id: `${tag}-a-newer`, providerId, name: "刘大头（较新）", openHours: [], active: true, createdAt: new Date("2026-12-24T00:00:00Z") },
        { id: `${tag}-m-inactive`, providerId, name: "王顾问（已停用）", openHours: [], active: false, createdAt: new Date("2026-12-10T00:00:00Z") },
      ],
    });

    const outChunks: string[] = [];
    const writer = {
      say: (t: string) => outChunks.push(t),
      apply: () => {},
      suggest: () => {},
    };

    const aggHandled = await tryRentalFastPath(
      {
        user: { id: "u1" } as never,
        scope: { scopeKey: "city:yintan", cityId: "yintan" },
        cityId: "yintan",
        cityName: "乳山银滩",
        provider: null,
        slots: {},
      },
      "商家电话",
      writer as never,
    );
    assert.equal(aggHandled, false);

    const ctx = {
      user: { id: "u1" } as never,
      scope: { scopeKey: `provider:${providerId}`, cityId: "yintan", providerId },
      cityId: "yintan",
      cityName: "乳山银滩",
      provider: { id: providerId, name: "测试金牌置业", phone: "13900008888", activeStaffNames: ["林顾问（最早）", "刘大头（较新）"] },
      slots: {},
    };
    const handled = await tryRentalFastPath(ctx, "AI", writer as never);
    assert.equal(handled, true);
    const reply = outChunks.join("");
    assert.ok(reply.includes("测试金牌置业"));
    assert.ok(reply.includes("13900008888"));
    assert.ok(reply.includes("房产顾问：林顾问（最早）、刘大头（较新）"), `排序或名单不正确: ${reply}`);
    assert.ok(!reply.includes("王顾问（已停用）"));

    const prompt = buildRentalPromptParts(ctx);
    assert.ok(prompt.dynamicTail.includes("13900008888"));
    assert.ok(prompt.dynamicTail.includes("林顾问（最早）、刘大头（较新）"));
    assert.ok(!prompt.dynamicTail.includes("王顾问（已停用）"));
  } finally {
    await db.viewingStaff.deleteMany({ where: { providerId } });
    await db.provider.deleteMany({ where: { id: providerId } });
  }
});

test("signRentalBind / verifyRentalBind: 支持可选 staffId 专属绑定令牌", async () => {
  const generic = await signRentalBind("p-demo", "STAFF", "7d");
  const genericPayload = await verifyRentalBind(generic);
  assert.ok(genericPayload);
  assert.equal(genericPayload.providerId, "p-demo");
  assert.equal(genericPayload.role, "STAFF");
  assert.equal(genericPayload.staffId, undefined);

  const bound = await signRentalBind("p-demo", "STAFF", "7d", "staff-123");
  const boundPayload = await verifyRentalBind(bound);
  assert.ok(boundPayload);
  assert.equal(boundPayload.providerId, "p-demo");
  assert.equal(boundPayload.role, "STAFF");
  assert.equal(boundPayload.staffId, "staff-123");
});

test("订单操作人隔离: STAFF 仅看自己处理的 active/history，OWNER 看全店，首次接单不被后续覆盖", async () => {
  const tag = `thandle-${Date.now()}`;
  const providerId = `${tag}-p`;
  const propertyId = `${tag}-prop`;

  try {
    await db.provider.create({
      data: { id: providerId, sceneId: "rental", cityId: "yintan", name: "测试隔离店", status: "ACTIVE" },
    });
    const [uOwner, uA, uB, customer] = await Promise.all([
      db.user.create({ data: { nickname: `${tag}-owner` } }),
      db.user.create({ data: { nickname: `${tag}-staffA` } }),
      db.user.create({ data: { nickname: `${tag}-staffB` } }),
      db.user.create({ data: { nickname: `${tag}-cust` } }),
    ]);
    const [mOwner, mA, mB] = await Promise.all([
      db.providerMember.create({ data: { providerId, userId: uOwner.id, role: "OWNER", active: true } }),
      db.providerMember.create({ data: { providerId, userId: uA.id, role: "STAFF", active: true } }),
      db.providerMember.create({ data: { providerId, userId: uB.id, role: "STAFF", active: true } }),
    ]);
    await db.property.create({
      data: {
        id: propertyId,
        providerId,
        cityId: "yintan",
        districtId: "dist-yintan-west",
        communityId: "comm-haijing-huayuan",
        title: "隔离测试房",
        layout: "2室1厅",
        bedrooms: 2,
        areaSqm: 70,
        description: "desc",
        coverPosterKey: "x.jpg",
        saleEnabled: true,
        active: true,
      },
    });

    const futureStart = new Date(Date.now() + 2 * 86400_000);
    const futureEnd = new Date(futureStart.getTime() + 45 * 60_000);
    const o1 = await db.propertyOrder.create({
      data: {
        orderNo: `${tag}1`.slice(-12),
        kind: "VIEWING",
        intent: "SALE",
        status: "PENDING",
        userId: customer.id,
        providerId,
        propertyId,
        startAt: futureStart,
        endAt: futureEnd,
        idempotencyKey: `${tag}-1`,
      },
    });
    const o2 = await db.propertyOrder.create({
      data: {
        orderNo: `${tag}2`.slice(-12),
        kind: "VIEWING",
        intent: "SALE",
        status: "PENDING",
        userId: customer.id,
        providerId,
        propertyId,
        startAt: new Date(futureStart.getTime() + 3600_000),
        endAt: new Date(futureEnd.getTime() + 3600_000),
        idempotencyKey: `${tag}-2`,
      },
    });

    // STAFF A 确认 o1，STAFF B 婉拒 o2
    await transitionPropertyOrder({
      orderId: o1.id,
      action: "confirm",
      actor: "merchant",
      opts: { handledByMemberId: mA.id },
    });
    await transitionPropertyOrder({
      orderId: o2.id,
      action: "reject",
      actor: "merchant",
      opts: { rejectReason: "暂不可看", handledByMemberId: mB.id },
    });
    // OWNER 后续代办完成 o1，不应覆盖原跟进人 mA.id
    await transitionPropertyOrder({
      orderId: o1.id,
      action: "complete",
      actor: "merchant",
      opts: { handledByMemberId: mOwner.id },
    });

    const [aSeen, bSeen, ownerSeen] = await Promise.all([
      db.propertyOrder.findMany({ where: buildHandledOrdersWhere([mA]), select: { id: true, handledByMemberId: true } }),
      db.propertyOrder.findMany({ where: buildHandledOrdersWhere([mB]), select: { id: true } }),
      db.propertyOrder.findMany({ where: buildHandledOrdersWhere([mOwner]), select: { id: true } }),
    ]);

    assert.deepEqual(aSeen.map((x) => x.id), [o1.id]);
    assert.equal(aSeen[0].handledByMemberId, mA.id);
    assert.deepEqual(bSeen.map((x) => x.id), [o2.id]);
    assert.equal(ownerSeen.length, 2);

    const userIds = [uOwner.id, uA.id, uB.id, customer.id];
    const convs = await db.conversation.findMany({ where: { userId: { in: userIds } }, select: { id: true } });
    if (convs.length) {
      await db.message.deleteMany({ where: { conversationId: { in: convs.map((c) => c.id) } } });
      await db.conversation.deleteMany({ where: { id: { in: convs.map((c) => c.id) } } });
    }
    await db.job.deleteMany({ where: { payload: { path: ["orderId"], equals: o1.id } } });
    await db.job.deleteMany({ where: { payload: { path: ["orderId"], equals: o2.id } } });
    await db.propertyOrder.deleteMany({ where: { providerId } });
    await db.property.deleteMany({ where: { providerId } });
    await db.providerMember.deleteMany({ where: { providerId } });
    await db.user.deleteMany({ where: { id: { in: userIds } } });
  } finally {
    await db.provider.deleteMany({ where: { id: providerId } });
  }
});
