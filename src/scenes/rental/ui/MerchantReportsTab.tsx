"use client";

import { useState } from "react";
import {
  AlertCircle,
  BarChart3,
  ChevronDown,
  ChevronUp,
  Flame,
  Lock,
  Send,
  Sparkles,
  TrendingUp,
} from "lucide-react";
import { BarList, FunnelChart, Heatmap, KpiRow, LineChart, RingChart } from "./reports/charts";
import {
  AI_ASK_DEMOS,
  PREVIEW_PLAN_META,
  RANGE_OPTIONS,
  REPORTS_MOCK,
  type AskDemoItem,
  type PreviewPlan,
  type ReportId,
  type ReportRange,
} from "./reports/mock-data";

/**
 * 商家工作台「经营报表」演示预览页（纯前端仿真数据，无真实后端请求）：
 * - 默认按商户真实 overview.plan 呈现三档解锁态；
 * - 顶部「预览档位切换」仅供销售演示切换三档差异（个人版 / 门店标准版 / 团队进阶版，不显示价格）；
 * - 默认展开「预约转化漏斗」与「房源热度榜」，其余 3 张折叠并露出核心 KPI 摘要。
 */
export default function MerchantReportsTab({
  defaultPlan = "STANDARD",
}: {
  defaultPlan?: PreviewPlan;
}) {
  const [previewPlan, setPreviewPlan] = useState<PreviewPlan>(defaultPlan);
  const [range, setRange] = useState<ReportRange>("30d");
  const [expanded, setExpanded] = useState<Record<ReportId, boolean>>({
    conversion: true,
    heat: true,
    viewings: false,
    occupancy: false,
    demand: false,
  });

  const [askInput, setAskInput] = useState("");
  const [activeDemo, setActiveDemo] = useState<AskDemoItem | null>(null);
  const [askHint, setAskHint] = useState("");

  const snapshot = REPORTS_MOCK[range];
  const reportsLocked = previewPlan === "BASIC";
  const askLocked = previewPlan !== "TEAM";

  const toggle = (id: ReportId) => setExpanded((prev) => ({ ...prev, [id]: !prev[id] }));

  function pickDemo(item: AskDemoItem) {
    setAskHint("");
    setActiveDemo(item);
    setAskInput(item.question);
  }

  function submitAsk(e: React.FormEvent) {
    e.preventDefault();
    if (!askInput.trim()) return;
    const matched = AI_ASK_DEMOS.find((d) => d.question === askInput.trim());
    if (matched) {
      setAskHint("");
      setActiveDemo(matched);
      return;
    }
    setActiveDemo(null);
    setAskHint("当前为演示预览模式，正式上线后支持自由中文提问；您可先点击上方 3 个预设问题体验效果。");
  }

  const cardShell = (
    id: ReportId,
    title: string,
    summary: string,
    badge: string,
    body: React.ReactNode,
  ) => {
    const isOpen = expanded[id];
    return (
      <section key={id} className="overflow-hidden rounded-2xl border border-gray-200/80 bg-white shadow-2xs">
        <button
          type="button"
          onClick={() => toggle(id)}
          aria-expanded={isOpen}
          className="flex w-full cursor-pointer items-center justify-between gap-2 px-3.5 py-3 text-left transition hover:bg-gray-50/70"
        >
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="text-[13px] font-bold text-gray-900">{title}</span>
              <span className="rounded-full bg-teal-50 px-1.5 py-0.5 text-[10px] font-medium text-teal-800">
                {badge}
              </span>
            </div>
            {!isOpen && <p className="mt-0.5 truncate text-[11px] text-gray-500 tabular-nums">{summary}</p>}
          </div>
          {isOpen ? (
            <ChevronUp className="h-4 w-4 shrink-0 text-gray-400" />
          ) : (
            <ChevronDown className="h-4 w-4 shrink-0 text-gray-400" />
          )}
        </button>
        {isOpen && <div className="space-y-3 border-t border-gray-100 px-3.5 py-3">{body}</div>}
      </section>
    );
  };

  return (
    <div className="m-4 space-y-3">
      {/* 示例预览标识 + 三档预览切换器（纯前端生效，不展示价格） */}
      <div className="rounded-2xl border border-amber-200/80 bg-amber-50/90 px-3.5 py-2.5">
        <div className="flex items-center gap-1.5 text-xs font-bold text-amber-950">
          <AlertCircle className="h-3.5 w-3.5 shrink-0 text-amber-700" />
          示例预览 · 即将上线
        </div>
        <p className="mt-0.5 text-[11px] leading-relaxed text-amber-900/90">
          当前展示为模拟经营数据，仅供功能演示；可切换下方档位查看不同套餐体验：
        </p>
        <div className="mt-2 grid grid-cols-3 gap-1.5">
          {(["BASIC", "STANDARD", "TEAM"] as const).map((plan) => {
            const active = previewPlan === plan;
            return (
              <button
                key={plan}
                type="button"
                onClick={() => setPreviewPlan(plan)}
                className={`cursor-pointer rounded-lg border px-2 py-1.5 text-[11px] font-semibold transition ${
                  active
                    ? "border-teal-700 bg-teal-700 text-white shadow-2xs"
                    : "border-amber-200 bg-white text-gray-700 hover:border-teal-300"
                }`}
              >
                {PREVIEW_PLAN_META[plan].label}
              </button>
            );
          })}
        </div>
      </div>

      {/* 顶部 AI 问数预览区 */}
      <section className="rounded-2xl border border-teal-200/80 bg-gradient-to-br from-teal-50/90 to-white p-3.5 shadow-2xs">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-[13px] font-bold text-teal-950">
            <Sparkles className="h-4 w-4 text-teal-700" />
            AI 问数
          </span>
          <span className="rounded-full bg-teal-700/10 px-2 py-0.5 text-[10px] font-semibold text-teal-800">
            团队进阶版专属
          </span>
        </div>

        {askLocked ? (
          <div className="mt-2.5 flex items-center justify-between gap-2 rounded-xl border border-dashed border-teal-200 bg-white/80 px-3 py-2.5 text-[11px] text-gray-600">
            <span className="inline-flex items-center gap-1.5">
              <Lock className="h-3.5 w-3.5 shrink-0 text-teal-700" />
              升级至「团队进阶版」即可用中文提问随时查数
            </span>
            <button
              type="button"
              onClick={() => setPreviewPlan("TEAM")}
              className="shrink-0 cursor-pointer rounded-full bg-teal-700 px-2.5 py-1 text-[10px] font-semibold text-white"
            >
              预览效果
            </button>
          </div>
        ) : (
          <div className="mt-2.5 space-y-2.5">
            <form onSubmit={submitAsk} className="flex items-center gap-2">
              <input
                type="text"
                value={askInput}
                onChange={(e) => setAskInput(e.target.value)}
                placeholder="例如：近30天哪套两居看得多但没人约？"
                className="min-w-0 flex-1 rounded-xl border border-teal-200 bg-white px-3 py-2 text-xs text-gray-900 placeholder:text-gray-400 focus:border-teal-600 focus:outline-none"
              />
              <button
                type="submit"
                aria-label="提问预览"
                className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-xl bg-teal-700 text-white hover:bg-teal-800"
              >
                <Send className="h-3.5 w-3.5" />
              </button>
            </form>

            <div className="flex flex-wrap gap-1.5">
              {AI_ASK_DEMOS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => pickDemo(item)}
                  className={`cursor-pointer rounded-full border px-2.5 py-1 text-[11px] transition ${
                    activeDemo?.id === item.id
                      ? "border-teal-700 bg-teal-700 font-medium text-white"
                      : "border-teal-200 bg-white text-teal-900 hover:bg-teal-50"
                  }`}
                >
                  {item.question}
                </button>
              ))}
            </div>

            {askHint && (
              <p className="rounded-xl bg-amber-50 px-3 py-2 text-[11px] text-amber-800">{askHint}</p>
            )}

            {activeDemo && (
              <div className="space-y-2.5 rounded-xl border border-teal-100 bg-white p-3">
                <p className="text-xs leading-relaxed font-medium text-gray-900">{activeDemo.conclusion}</p>
                <BarList items={activeDemo.bars} ariaLabel="AI 问数示例图表" />
                <details className="rounded-lg bg-[#FAF8F5] px-2.5 py-1.5 text-[10px] text-gray-500">
                  <summary className="cursor-pointer font-medium text-gray-600">查看统计口径</summary>
                  <p className="mt-1 leading-relaxed">{activeDemo.caliber}</p>
                </details>
              </div>
            )}
          </div>
        )}
      </section>

      {/* 时间区间切换 */}
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-bold text-gray-800">
          <BarChart3 className="h-3.5 w-3.5 text-teal-700" />
          基础经营报表
        </span>
        <div className="flex rounded-xl border border-gray-200/80 bg-white p-0.5">
          {RANGE_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setRange(opt.id)}
              className={`cursor-pointer rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
                range === opt.id ? "bg-teal-700 text-white" : "text-gray-600 hover:text-gray-900"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* 5 张报表（BASIC 展示半透明锁遮罩 + 升级引导） */}
      <div className="relative space-y-3">
        {reportsLocked && (
          <div className="absolute inset-0 z-10 flex items-start justify-center rounded-2xl bg-white/75 px-5 pt-16 backdrop-blur-[2px]">
            <div className="w-full rounded-2xl border border-teal-200 bg-white p-4 text-center shadow-lg">
              <div className="mx-auto flex h-9 w-9 items-center justify-center rounded-full bg-teal-50 text-teal-700">
                <Lock className="h-4 w-4" />
              </div>
              <p className="mt-2 text-sm font-bold text-gray-900">升级解锁基础经营报表</p>
              <p className="mt-1 text-[11px] leading-relaxed text-gray-500">
                「门店标准版」起包含预约转化、房源热度榜、带看统计、短租入住率与客户需求分布 5 大看板。
              </p>
              <div className="mt-3 flex justify-center gap-2">
                <button
                  type="button"
                  onClick={() => setPreviewPlan("STANDARD")}
                  className="cursor-pointer rounded-full bg-teal-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-teal-800"
                >
                  预览门店标准版
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewPlan("TEAM")}
                  className="cursor-pointer rounded-full border border-teal-200 bg-teal-50 px-3.5 py-1.5 text-xs font-semibold text-teal-800 hover:bg-teal-100"
                >
                  预览团队进阶版
                </button>
              </div>
            </div>
          </div>
        )}

        <div className={reportsLocked ? "pointer-events-none space-y-3 select-none opacity-65" : "space-y-3"}>
          {/* ① 预约转化漏斗 */}
          {cardShell(
            "conversion",
            "预约转化漏斗",
            snapshot.conversion.summary,
            snapshot.rangeLabel,
            <>
              <KpiRow items={snapshot.conversion.kpis} />
              <FunnelChart stages={snapshot.conversion.funnel} />
              <div className="space-y-1.5 rounded-xl bg-[#FAF8F5] p-2.5">
                <div className="text-[11px] font-bold text-gray-800">流失原因 Top</div>
                {snapshot.conversion.lossReasons.map((r) => (
                  <div key={r.label} className="flex items-center justify-between text-[11px]">
                    <span className="text-gray-600">
                      <span className="mr-1.5 rounded bg-gray-200/80 px-1 py-0.5 text-[10px] text-gray-600">
                        {r.tag}
                      </span>
                      {r.label}
                    </span>
                    <span className="font-semibold text-gray-900 tabular-nums">{r.count} 单</span>
                  </div>
                ))}
              </div>
            </>,
          )}

          {/* ② 房源热度榜 */}
          {cardShell(
            "heat",
            "房源热度榜",
            snapshot.heat.summary,
            "含冷门提醒",
            <>
              <KpiRow items={snapshot.heat.kpis} />
              <div className="space-y-2">
                {snapshot.heat.rows.map((row, idx) => (
                  <div key={row.id} className="rounded-xl border border-gray-100 bg-[#FAF8F5] px-2.5 py-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0 truncate text-xs font-bold text-gray-900">
                        <span className="mr-1.5 inline-flex h-4 w-4 items-center justify-center rounded bg-teal-700 text-[10px] text-white tabular-nums">
                          {idx + 1}
                        </span>
                        {row.community} · {row.title}
                      </div>
                      <span className="inline-flex shrink-0 items-center gap-0.5 text-xs font-bold text-amber-700 tabular-nums">
                        <Flame className="h-3 w-3" />
                        {row.heatScore}
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap gap-x-2.5 gap-y-0.5 text-[10px] text-gray-500 tabular-nums">
                      <span>曝光 {row.impressions}</span>
                      <span>详情 {row.details}</span>
                      <span>对比 {row.compares}</span>
                      <span>播放 {row.videoPlays}</span>
                      <span className="font-semibold text-teal-800">预约 {row.orders}</span>
                    </div>
                  </div>
                ))}
              </div>
              {snapshot.heat.cold.length > 0 && (
                <div className="space-y-1.5 rounded-xl border border-amber-200/70 bg-amber-50/70 p-2.5">
                  <div className="text-[11px] font-bold text-amber-900">冷门房源提醒</div>
                  {snapshot.heat.cold.map((c) => (
                    <div key={c.id} className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="truncate text-amber-950">
                        {c.title}（在架 {c.daysListed} 天 · 曝光 {c.impressions}）
                      </span>
                      <span className="shrink-0 rounded-full bg-white px-2 py-0.5 text-[10px] font-medium text-amber-800">
                        {c.advice}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </>,
          )}

          {/* ③ 带看与预约统计 */}
          {cardShell(
            "viewings",
            "带看与预约统计",
            snapshot.viewings.summary,
            "排班参考",
            <>
              <KpiRow items={snapshot.viewings.kpis} />
              <RingChart
                primaryLabel="实地看房"
                primaryValue={snapshot.viewings.inPerson}
                secondaryLabel="微信视频带看"
                secondaryValue={snapshot.viewings.video}
              />
              <div>
                <div className="mb-1.5 inline-flex items-center gap-1 text-[11px] font-bold text-gray-800">
                  <TrendingUp className="h-3 w-3 text-teal-700" />
                  趋势分布
                </div>
                <LineChart
                  labels={snapshot.viewings.weekLabels}
                  series={snapshot.viewings.weekSeries}
                  ariaLabel="带看量趋势折线图"
                />
              </div>
              <div>
                <div className="mb-1.5 text-[11px] font-bold text-gray-800">带看高峰时段（星期 × 时间）</div>
                <Heatmap
                  weekdays={snapshot.viewings.heatmapWeekdays}
                  hours={snapshot.viewings.heatmapHours}
                  matrix={snapshot.viewings.heatmap}
                />
              </div>
            </>,
          )}

          {/* ④ 短租入住率与估算收入 */}
          {cardShell(
            "occupancy",
            "短租入住率与估算收入",
            snapshot.occupancy.summary,
            "含线下锁档",
            <>
              <KpiRow items={snapshot.occupancy.kpis} />
              <BarList
                items={snapshot.occupancy.rows.map((r) => ({
                  label: r.label,
                  value: r.ratePct,
                  display: `${r.ratePct}% · ${r.nights}晚 · ¥${r.revenueYuan.toLocaleString()}`,
                }))}
                ariaLabel="短租房源入住率排行"
              />
              <div>
                <div className="mb-1.5 text-[11px] font-bold text-gray-800">估算收入趋势（元）</div>
                <LineChart
                  labels={snapshot.occupancy.monthLabels}
                  series={snapshot.occupancy.revenueSeries}
                  ariaLabel="短租估算收入趋势折线图"
                />
              </div>
            </>,
          )}

          {/* ⑤ 客户需求分布 */}
          {cardShell(
            "demand",
            "客户需求分布",
            snapshot.demand.summary,
            "供需缺口",
            <>
              <KpiRow items={snapshot.demand.kpis} />
              <div>
                <div className="mb-1.5 text-[11px] font-bold text-gray-800">预算偏好与在架供给</div>
                <BarList
                  items={snapshot.demand.budgetRows.map((r) => ({
                    label: r.label,
                    value: r.demandUsers,
                    display: `${r.demandUsers}人 / 在架${r.supplyCount}套`,
                    hint: r.gapLabel,
                  }))}
                  barColor="bg-amber-500"
                  ariaLabel="客户预算需求分布图"
                />
              </div>
              <div>
                <div className="mb-1.5 text-[11px] font-bold text-gray-800">户型偏好与在架供给</div>
                <BarList
                  items={snapshot.demand.bedroomRows.map((r) => ({
                    label: r.label,
                    value: r.demandUsers,
                    display: `${r.demandUsers}人 / 在架${r.supplyCount}套`,
                    hint: r.gapLabel,
                  }))}
                  ariaLabel="客户户型需求分布图"
                />
              </div>
              <div className="space-y-1 rounded-xl border border-teal-100 bg-teal-50/70 p-2.5">
                <div className="text-[11px] font-bold text-teal-950">补房建议 · 供需缺口 Top 3</div>
                {snapshot.demand.gaps.map((g, idx) => (
                  <p key={g} className="text-[11px] text-teal-900">
                    {idx + 1}. {g}
                  </p>
                ))}
              </div>
            </>,
          )}
        </div>
      </div>
    </div>
  );
}
