import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import MerchantReportsTab from "../src/scenes/rental/ui/MerchantReportsTab";
import { haircutClientConfig } from "../src/scenes/haircut/ui/client";
import { rentalClientConfig } from "../src/scenes/rental/ui/client";
import {
  AI_ASK_DEMOS,
  PREVIEW_PLAN_META,
  RANGE_OPTIONS,
  REPORTS_MOCK,
} from "../src/scenes/rental/ui/reports/mock-data";

test("reports mock-data: 三档命名不含价格且区间数据完整", () => {
  assert.equal(PREVIEW_PLAN_META.BASIC.label, "个人版");
  assert.equal(PREVIEW_PLAN_META.STANDARD.label, "门店标准版");
  assert.equal(PREVIEW_PLAN_META.TEAM.label, "团队进阶版");

  for (const opt of RANGE_OPTIONS) {
    const snap = REPORTS_MOCK[opt.id];
    assert.ok(snap.conversion.funnel.length === 3);
    assert.ok(snap.heat.rows.length > 0);
    assert.ok(snap.viewings.heatmap.length === 7);
    assert.ok(snap.occupancy.rows.length > 0);
    assert.ok(snap.demand.gaps.length === 3);
  }
  assert.equal(AI_ASK_DEMOS.length, 3);
});

test("MerchantReportsTab SSR: 三档状态正确且不显示任何价格", () => {
  const basicHtml = renderToStaticMarkup(createElement(MerchantReportsTab, { defaultPlan: "BASIC" }));
  assert.ok(basicHtml.includes("示例预览 · 即将上线"));
  assert.ok(basicHtml.includes("个人版"));
  assert.ok(basicHtml.includes("门店标准版"));
  assert.ok(basicHtml.includes("团队进阶版"));
  assert.ok(basicHtml.includes("升级解锁基础经营报表"));
  assert.ok(!basicHtml.includes("999"));
  assert.ok(!basicHtml.includes("1,999"));
  assert.ok(!basicHtml.includes("3,999"));
  assert.ok(!basicHtml.includes("个人/夫妻版"));

  const stdHtml = renderToStaticMarkup(createElement(MerchantReportsTab, { defaultPlan: "STANDARD" }));
  assert.ok(!stdHtml.includes("升级解锁基础经营报表"));
  assert.ok(stdHtml.includes("升级至「团队进阶版」即可用中文提问随时查数"));
  assert.ok(stdHtml.includes("预约转化漏斗"));
  assert.ok(stdHtml.includes("房源热度榜"));

  const teamHtml = renderToStaticMarkup(createElement(MerchantReportsTab, { defaultPlan: "TEAM" }));
  assert.ok(!teamHtml.includes("升级解锁基础经营报表"));
  assert.ok(!teamHtml.includes("升级至「团队进阶版」即可用中文提问随时查数"));
  assert.ok(teamHtml.includes(AI_ASK_DEMOS[0].question));
});

test("Composer 默认水印按场景与是否带商户区分", () => {
  assert.equal(
    rentalClientConfig.getPlaceholder?.({
      city: { id: "yintan", name: "乳山银滩" },
      scopeProvider: null,
      featured: [],
      totalProperties: 0,
      activeOrder: null,
    }),
    "",
  );
  assert.equal(
    rentalClientConfig.getPlaceholder?.({
      city: { id: "yintan", name: "乳山银滩" },
      scopeProvider: { id: "provider-1", name: "阳光置业" },
      featured: [],
      totalProperties: 1,
      activeOrder: null,
    }),
    "输入“商家名”，“商家电话”和“房产顾问”",
  );
  assert.equal(
    haircutClientConfig.getPlaceholder?.({} as never),
    "输入“剪发”“地址”或“营业时间”...",
  );
});
