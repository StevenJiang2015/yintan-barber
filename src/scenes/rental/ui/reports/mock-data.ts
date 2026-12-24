// 第一期基础报表 + AI 问数演示模拟数据（纯前端静态数据，对齐 docs/REPORTS_METRICS.md 契约）。
// 后续接入 GET /api/rental/reports/[report] 时可直接替换数据来源，无需重写 UI 与图表组件。

export type PreviewPlan = "BASIC" | "STANDARD" | "TEAM";

export type ReportRange = "7d" | "30d" | "this_month";

export type ReportId = "conversion" | "heat" | "viewings" | "occupancy" | "demand";

export const PREVIEW_PLAN_META: Record<PreviewPlan, { label: string; shortLabel: string; tag: string }> = {
  BASIC: { label: "个人版", shortLabel: "个人版", tag: "不含报表" },
  STANDARD: { label: "门店标准版", shortLabel: "标准版", tag: "基础报表" },
  TEAM: { label: "团队进阶版", shortLabel: "进阶版", tag: "报表 + AI 问数" },
};

export const RANGE_OPTIONS: { id: ReportRange; label: string }[] = [
  { id: "7d", label: "近 7 天" },
  { id: "30d", label: "近 30 天" },
  { id: "this_month", label: "本月" },
];

export type KpiItem = {
  label: string;
  value: string;
  delta?: string;
  tone?: "default" | "teal" | "amber";
};

export type FunnelStage = { label: string; count: number; rateText: string };
export type LossReason = { label: string; count: number; tag: string };
export type HeatRow = {
  id: string;
  title: string;
  community: string;
  impressions: number;
  details: number;
  compares: number;
  videoPlays: number;
  orders: number;
  heatScore: number;
};
export type ColdProperty = { id: string; title: string; daysListed: number; impressions: number; advice: string };
export type OccupancyRow = { label: string; ratePct: number; nights: number; revenueYuan: number };
export type DemandRow = { label: string; demandUsers: number; supplyCount: number; gapLabel?: string };
export type LineSeries = { label: string; color: string; values: number[] };

export type ReportsSnapshot = {
  rangeLabel: string;
  conversion: {
    kpis: KpiItem[];
    summary: string;
    funnel: FunnelStage[];
    lossReasons: LossReason[];
  };
  heat: {
    kpis: KpiItem[];
    summary: string;
    rows: HeatRow[];
    cold: ColdProperty[];
  };
  viewings: {
    kpis: KpiItem[];
    summary: string;
    inPerson: number;
    video: number;
    weekLabels: string[];
    weekSeries: LineSeries[];
    heatmapHours: string[];
    heatmapWeekdays: string[];
    /** 7 行（周一到周日）× 5 列时段强度 0–4 */
    heatmap: number[][];
  };
  occupancy: {
    kpis: KpiItem[];
    summary: string;
    rows: OccupancyRow[];
    monthLabels: string[];
    revenueSeries: LineSeries[];
  };
  demand: {
    kpis: KpiItem[];
    summary: string;
    budgetRows: DemandRow[];
    bedroomRows: DemandRow[];
    gaps: string[];
  };
};

export const REPORTS_MOCK: Record<ReportRange, ReportsSnapshot> = {
  "7d": {
    rangeLabel: "近 7 天",
    conversion: {
      kpis: [
        { label: "发起意向单", value: "28 单", delta: "+17%", tone: "teal" },
        { label: "商户确认率", value: "78.6%", delta: "+4.2%", tone: "teal" },
        { label: "完成率", value: "57.1%", delta: "+2.1%" },
        { label: "平均确认耗时", value: "1.4 小时", delta: "较上期快 18 分钟" },
      ],
      summary: "28 单 · 确认率 78.6%",
      funnel: [
        { label: "发起预约 / 租房意向", count: 28, rateText: "100%" },
        { label: "商户确认接单", count: 22, rateText: "78.6%" },
        { label: "完成带看 / 办理入住", count: 16, rateText: "57.1%" },
      ],
      lossReasons: [
        { label: "客户临时改期取消", count: 4, tag: "取消" },
        { label: "该日期已被预订", count: 3, tag: "拒绝" },
        { label: "超时未确认自动释放", count: 2, tag: "过期" },
        { label: "该时段顾问已约满", count: 1, tag: "拒绝" },
      ],
    },
    heat: {
      kpis: [
        { label: "总曝光", value: "412 次", tone: "teal" },
        { label: "详情查看", value: "96 次" },
        { label: "视频播放", value: "58 次" },
        { label: "冷门待优化", value: "2 套", tone: "amber" },
      ],
      summary: "热度第 1：海景花园两居",
      rows: [
        { id: "h1", title: "南北通透供暖电梯两居", community: "海景花园", impressions: 138, details: 36, compares: 19, videoPlays: 26, orders: 7, heatScore: 573 },
        { id: "h2", title: "一线正海景精装两居", community: "阳光海岸", impressions: 112, details: 28, compares: 14, videoPlays: 19, orders: 5, heatScore: 433 },
        { id: "h3", title: "精装海景托管两居公寓", community: "悦海公馆", impressions: 84, details: 18, compares: 9, videoPlays: 9, orders: 3, heatScore: 270 },
        { id: "h4", title: "亲民一居室安静养老房", community: "蔚蓝湾", impressions: 48, details: 9, compares: 4, videoPlays: 4, orders: 1, heatScore: 127 },
      ],
      cold: [
        { id: "c1", title: "深蓝小城一期 40㎡ 小一居", daysListed: 12, impressions: 3, advice: "建议补拍视频" },
        { id: "c2", title: "山水嘉苑 65㎡ 两居", daysListed: 9, impressions: 4, advice: "建议推广/置顶" },
      ],
    },
    viewings: {
      kpis: [
        { label: "带看总量", value: "19 组", tone: "teal" },
        { label: "实地看房", value: "11 组", delta: "57.9%" },
        { label: "微信视频带看", value: "8 组", delta: "42.1%" },
        { label: "高峰时段", value: "周六 10–16 点" },
      ],
      summary: "实地 11 · 视频 8",
      inPerson: 11,
      video: 8,
      weekLabels: ["周一", "周二", "周三", "周四", "周五", "周六", "周日"],
      weekSeries: [
        { label: "实地看房", color: "#0f766e", values: [1, 1, 2, 1, 1, 3, 2] },
        { label: "视频带看", color: "#d97706", values: [1, 1, 1, 2, 1, 1, 1] },
      ],
      heatmapWeekdays: ["一", "二", "三", "四", "五", "六", "日"],
      heatmapHours: ["9点", "11点", "14点", "16点", "18点"],
      heatmap: [
        [0, 1, 1, 1, 0],
        [1, 0, 1, 0, 0],
        [1, 1, 2, 1, 0],
        [0, 2, 1, 1, 1],
        [1, 1, 1, 1, 0],
        [2, 4, 4, 3, 1],
        [2, 3, 2, 2, 0],
      ],
    },
    occupancy: {
      kpis: [
        { label: "短租入住率", value: "64.3%", delta: "+6.5%", tone: "teal" },
        { label: "订单间夜", value: "36 晚" },
        { label: "线下锁档", value: "9 晚" },
        { label: "估算收入", value: "¥8,640", tone: "teal" },
      ],
      summary: "入住率 64.3% · ¥8,640",
      rows: [
        { label: "海景花园 · 供暖两居", ratePct: 86, nights: 6, revenueYuan: 2520 },
        { label: "悦海公馆 · A栋两居", ratePct: 71, nights: 5, revenueYuan: 2150 },
        { label: "阳光海岸 · 海景两居", ratePct: 57, nights: 4, revenueYuan: 2280 },
        { label: "蔚蓝湾 · 亲民一居", ratePct: 43, nights: 3, revenueYuan: 1690 },
      ],
      monthLabels: ["第1天", "第2天", "第3天", "第4天", "第5天", "第6天", "第7天"],
      revenueSeries: [{ label: "估算收入(元)", color: "#0f766e", values: [920, 1180, 1340, 1210, 1450, 1380, 1160] }],
    },
    demand: {
      kpis: [
        { label: "有偏好客户", value: "34 人", tone: "teal" },
        { label: "供暖刚需占比", value: "68%" },
        { label: "最热户型", value: "两居室" },
        { label: "明显缺口", value: "3 档", tone: "amber" },
      ],
      summary: "两居供暖需求最旺",
      budgetRows: [
        { label: "20–35 万（售）", demandUsers: 11, supplyCount: 2, gapLabel: "缺口高" },
        { label: "35–50 万（售）", demandUsers: 7, supplyCount: 3 },
        { label: "100–200 元/晚", demandUsers: 10, supplyCount: 2, gapLabel: "缺口高" },
        { label: "200–350 元/晚", demandUsers: 6, supplyCount: 3 },
      ],
      bedroomRows: [
        { label: "一居室", demandUsers: 9, supplyCount: 4 },
        { label: "两居室", demandUsers: 18, supplyCount: 3, gapLabel: "急需补房" },
        { label: "三居室", demandUsers: 7, supplyCount: 1 },
      ],
      gaps: ["两居室 + 集中供暖（18 人求购/求租，仅 3 套在架）", "20–35 万低总价带电梯两居", "100–200 元/晚长住过冬短租房"],
    },
  },
  "30d": {
    rangeLabel: "近 30 天",
    conversion: {
      kpis: [
        { label: "发起意向单", value: "104 单", delta: "+22%", tone: "teal" },
        { label: "商户确认率", value: "81.7%", delta: "+5.1%", tone: "teal" },
        { label: "完成率", value: "62.5%", delta: "+3.4%" },
        { label: "平均确认耗时", value: "1.2 小时", delta: "较上期快 24 分钟" },
      ],
      summary: "104 单 · 确认率 81.7%",
      funnel: [
        { label: "发起预约 / 租房意向", count: 104, rateText: "100%" },
        { label: "商户确认接单", count: 85, rateText: "81.7%" },
        { label: "完成带看 / 办理入住", count: 65, rateText: "62.5%" },
      ],
      lossReasons: [
        { label: "客户临时改期取消", count: 13, tag: "取消" },
        { label: "该日期已被预订", count: 9, tag: "拒绝" },
        { label: "超时未确认自动释放", count: 6, tag: "过期" },
        { label: "该时段顾问已约满", count: 4, tag: "拒绝" },
        { label: "房源维护暂不可看", count: 2, tag: "拒绝" },
      ],
    },
    heat: {
      kpis: [
        { label: "总曝光", value: "1,860 次", tone: "teal" },
        { label: "详情查看", value: "438 次" },
        { label: "视频播放", value: "274 次" },
        { label: "冷门待优化", value: "2 套", tone: "amber" },
      ],
      summary: "热度第 1：海景花园两居",
      rows: [
        { id: "h1", title: "南北通透供暖电梯两居", community: "海景花园", impressions: 612, details: 158, compares: 84, videoPlays: 112, orders: 29, heatScore: 2478 },
        { id: "h2", title: "一线正海景精装两居", community: "阳光海岸", impressions: 498, details: 121, compares: 62, videoPlays: 86, orders: 22, heatScore: 1917 },
        { id: "h3", title: "精装海景托管两居公寓", community: "悦海公馆", impressions: 390, details: 88, compares: 41, videoPlays: 48, orders: 15, heatScore: 1317 },
        { id: "h4", title: "亲民一居室安静养老房", community: "蔚蓝湾", impressions: 240, details: 49, compares: 18, videoPlays: 22, orders: 8, heatScore: 711 },
      ],
      cold: [
        { id: "c1", title: "深蓝小城一期 40㎡ 小一居", daysListed: 19, impressions: 4, advice: "建议补拍视频" },
        { id: "c2", title: "山水嘉苑 65㎡ 两居", daysListed: 14, impressions: 3, advice: "建议推广/置顶" },
      ],
    },
    viewings: {
      kpis: [
        { label: "带看总量", value: "74 组", tone: "teal" },
        { label: "实地看房", value: "43 组", delta: "58.1%" },
        { label: "微信视频带看", value: "31 组", delta: "41.9%" },
        { label: "高峰时段", value: "周末 10–16 点" },
      ],
      summary: "实地 43 · 视频 31",
      inPerson: 43,
      video: 31,
      weekLabels: ["第1周", "第2周", "第3周", "第4周"],
      weekSeries: [
        { label: "实地看房", color: "#0f766e", values: [9, 11, 10, 13] },
        { label: "视频带看", color: "#d97706", values: [6, 8, 9, 8] },
      ],
      heatmapWeekdays: ["一", "二", "三", "四", "五", "六", "日"],
      heatmapHours: ["9点", "11点", "14点", "16点", "18点"],
      heatmap: [
        [1, 2, 2, 1, 0],
        [1, 1, 2, 1, 0],
        [2, 2, 3, 2, 1],
        [1, 3, 2, 2, 1],
        [2, 2, 3, 2, 1],
        [3, 4, 4, 4, 2],
        [3, 4, 3, 3, 1],
      ],
    },
    occupancy: {
      kpis: [
        { label: "短租入住率", value: "71.2%", delta: "+8.4%", tone: "teal" },
        { label: "订单间夜", value: "164 晚" },
        { label: "线下锁档", value: "35 晚" },
        { label: "估算收入", value: "¥38,420", tone: "teal" },
      ],
      summary: "入住率 71.2% · ¥38,420",
      rows: [
        { label: "海景花园 · 供暖两居", ratePct: 87, nights: 26, revenueYuan: 10920 },
        { label: "悦海公馆 · A栋两居", ratePct: 77, nights: 23, revenueYuan: 9890 },
        { label: "阳光海岸 · 海景两居", ratePct: 63, nights: 19, revenueYuan: 10830 },
        { label: "蔚蓝湾 · 亲民一居", ratePct: 53, nights: 16, revenueYuan: 6780 },
      ],
      monthLabels: ["第1周", "第2周", "第3周", "第4周"],
      revenueSeries: [{ label: "估算收入(元)", color: "#0f766e", values: [7850, 9620, 10240, 10710] }],
    },
    demand: {
      kpis: [
        { label: "有偏好客户", value: "126 人", tone: "teal" },
        { label: "供暖刚需占比", value: "72%" },
        { label: "最热户型", value: "两居室" },
        { label: "明显缺口", value: "3 档", tone: "amber" },
      ],
      summary: "两居供暖需求最旺",
      budgetRows: [
        { label: "20–35 万（售）", demandUsers: 39, supplyCount: 2, gapLabel: "缺口高" },
        { label: "35–50 万（售）", demandUsers: 28, supplyCount: 3 },
        { label: "100–200 元/晚", demandUsers: 36, supplyCount: 2, gapLabel: "缺口高" },
        { label: "200–350 元/晚", demandUsers: 23, supplyCount: 3 },
      ],
      bedroomRows: [
        { label: "一居室", demandUsers: 34, supplyCount: 4 },
        { label: "两居室", demandUsers: 68, supplyCount: 3, gapLabel: "急需补房" },
        { label: "三居室", demandUsers: 24, supplyCount: 1 },
      ],
      gaps: ["两居室 + 集中供暖（68 人求购/求租，仅 3 套在架）", "20–35 万低总价带电梯两居", "100–200 元/晚长住过冬短租房"],
    },
  },
  this_month: {
    rangeLabel: "本月",
    conversion: {
      kpis: [
        { label: "发起意向单", value: "86 单", delta: "+14%", tone: "teal" },
        { label: "商户确认率", value: "80.2%", delta: "+3.8%", tone: "teal" },
        { label: "完成率", value: "60.5%", delta: "+1.9%" },
        { label: "平均确认耗时", value: "1.3 小时", delta: "较上月快 21 分钟" },
      ],
      summary: "86 单 · 确认率 80.2%",
      funnel: [
        { label: "发起预约 / 租房意向", count: 86, rateText: "100%" },
        { label: "商户确认接单", count: 69, rateText: "80.2%" },
        { label: "完成带看 / 办理入住", count: 52, rateText: "60.5%" },
      ],
      lossReasons: [
        { label: "客户临时改期取消", count: 10, tag: "取消" },
        { label: "该日期已被预订", count: 7, tag: "拒绝" },
        { label: "超时未确认自动释放", count: 5, tag: "过期" },
        { label: "该时段顾问已约满", count: 3, tag: "拒绝" },
      ],
    },
    heat: {
      kpis: [
        { label: "总曝光", value: "1,520 次", tone: "teal" },
        { label: "详情查看", value: "352 次" },
        { label: "视频播放", value: "219 次" },
        { label: "冷门待优化", value: "2 套", tone: "amber" },
      ],
      summary: "热度第 1：海景花园两居",
      rows: [
        { id: "h1", title: "南北通透供暖电梯两居", community: "海景花园", impressions: 496, details: 129, compares: 69, videoPlays: 92, orders: 23, heatScore: 2010 },
        { id: "h2", title: "一线正海景精装两居", community: "阳光海岸", impressions: 408, details: 98, compares: 50, videoPlays: 71, orders: 18, heatScore: 1567 },
        { id: "h3", title: "精装海景托管两居公寓", community: "悦海公馆", impressions: 320, details: 72, compares: 34, videoPlays: 38, orders: 12, heatScore: 1068 },
        { id: "h4", title: "亲民一居室安静养老房", community: "蔚蓝湾", impressions: 196, details: 38, compares: 15, videoPlays: 18, orders: 6, heatScore: 565 },
      ],
      cold: [
        { id: "c1", title: "深蓝小城一期 40㎡ 小一居", daysListed: 17, impressions: 4, advice: "建议补拍视频" },
        { id: "c2", title: "山水嘉苑 65㎡ 两居", daysListed: 12, impressions: 3, advice: "建议推广/置顶" },
      ],
    },
    viewings: {
      kpis: [
        { label: "带看总量", value: "61 组", tone: "teal" },
        { label: "实地看房", value: "36 组", delta: "59.0%" },
        { label: "微信视频带看", value: "25 组", delta: "41.0%" },
        { label: "高峰时段", value: "周末 10–16 点" },
      ],
      summary: "实地 36 · 视频 25",
      inPerson: 36,
      video: 25,
      weekLabels: ["第1周", "第2周", "第3周", "第4周"],
      weekSeries: [
        { label: "实地看房", color: "#0f766e", values: [8, 10, 9, 9] },
        { label: "视频带看", color: "#d97706", values: [6, 7, 6, 6] },
      ],
      heatmapWeekdays: ["一", "二", "三", "四", "五", "六", "日"],
      heatmapHours: ["9点", "11点", "14点", "16点", "18点"],
      heatmap: [
        [1, 1, 2, 1, 0],
        [0, 1, 2, 1, 0],
        [1, 2, 2, 2, 1],
        [1, 2, 2, 1, 1],
        [1, 2, 2, 2, 0],
        [3, 4, 4, 3, 1],
        [2, 3, 3, 2, 1],
      ],
    },
    occupancy: {
      kpis: [
        { label: "短租入住率", value: "69.5%", delta: "+7.1%", tone: "teal" },
        { label: "订单间夜", value: "136 晚" },
        { label: "线下锁档", value: "28 晚" },
        { label: "估算收入", value: "¥31,860", tone: "teal" },
      ],
      summary: "入住率 69.5% · ¥31,860",
      rows: [
        { label: "海景花园 · 供暖两居", ratePct: 84, nights: 21, revenueYuan: 8820 },
        { label: "悦海公馆 · A栋两居", ratePct: 75, nights: 19, revenueYuan: 8170 },
        { label: "阳光海岸 · 海景两居", ratePct: 62, nights: 16, revenueYuan: 9120 },
        { label: "蔚蓝湾 · 亲民一居", ratePct: 50, nights: 12, revenueYuan: 5750 },
      ],
      monthLabels: ["第1周", "第2周", "第3周", "第4周"],
      revenueSeries: [{ label: "估算收入(元)", color: "#0f766e", values: [6920, 8140, 8560, 8240] }],
    },
    demand: {
      kpis: [
        { label: "有偏好客户", value: "102 人", tone: "teal" },
        { label: "供暖刚需占比", value: "71%" },
        { label: "最热户型", value: "两居室" },
        { label: "明显缺口", value: "3 档", tone: "amber" },
      ],
      summary: "两居供暖需求最旺",
      budgetRows: [
        { label: "20–35 万（售）", demandUsers: 32, supplyCount: 2, gapLabel: "缺口高" },
        { label: "35–50 万（售）", demandUsers: 22, supplyCount: 3 },
        { label: "100–200 元/晚", demandUsers: 29, supplyCount: 2, gapLabel: "缺口高" },
        { label: "200–350 元/晚", demandUsers: 19, supplyCount: 3 },
      ],
      bedroomRows: [
        { label: "一居室", demandUsers: 27, supplyCount: 4 },
        { label: "两居室", demandUsers: 56, supplyCount: 3, gapLabel: "急需补房" },
        { label: "三居室", demandUsers: 19, supplyCount: 1 },
      ],
      gaps: ["两居室 + 集中供暖（56 人求购/求租，仅 3 套在架）", "20–35 万低总价带电梯两居", "100–200 元/晚长住过冬短租房"],
    },
  },
};

export type AskDemoItem = {
  id: string;
  question: string;
  conclusion: string;
  bars: { label: string; value: number; display: string; hint?: string }[];
  caliber: string;
};

export const AI_ASK_DEMOS: AskDemoItem[] = [
  {
    id: "hot-no-order",
    question: "近 30 天哪几套两居看得多但预约少？",
    conclusion: "「阳光海岸 · 一线正海景两居」详情 121 次但预约 22 单，转化略低于「海景花园」（158 次 / 29 单）；「山水嘉苑 65㎡ 两居」曝光偏低，建议补拍实拍视频。",
    bars: [
      { label: "海景花园 · 供暖两居", value: 158, display: "158 次 / 29 单", hint: "转化 18.4%" },
      { label: "阳光海岸 · 海景两居", value: 121, display: "121 次 / 22 单", hint: "转化 18.2%" },
      { label: "悦海公馆 · 托管两居", value: 88, display: "88 次 / 15 单", hint: "转化 17.0%" },
      { label: "山水嘉苑 · 65㎡两居", value: 3, display: "3 次 / 0 单", hint: "建议补视频" },
    ],
    caliber: "指标：details（详情查看）、orders_created（发起单数） · 维度：property · 筛选：bedrooms=2 · 时间：近 30 天（示例数据）",
  },
  {
    id: "supply-gap",
    question: "20–35 万带供暖两居，有多少客户想要、我们在架几套？",
    conclusion: "近 30 天有 39 位客户明确偏好 20–35 万价位，而本店在架仅 2 套匹配房源，属于高缺口档位，建议优先补充同价位供暖电梯两居。",
    bars: [
      { label: "需求客户数", value: 39, display: "39 位客户", hint: "最新偏好口径" },
      { label: "当前在架房源", value: 2, display: "2 套在架", hint: "供需比 19.5:1" },
    ],
    caliber: "指标：demand_users（区间内每人最新一次偏好）对比 Property(active=true) · 时间：近 30 天（示例数据）",
  },
  {
    id: "video-ratio",
    question: "本月实地看房和微信视频带看各占多少？",
    conclusion: "本月累计带看 61 组，其中实地看房 36 组（59.0%），微信视频带看 25 组（41.0%），周末 10–16 点为最高峰。",
    bars: [
      { label: "实地看房", value: 36, display: "36 组（59.0%）" },
      { label: "微信视频带看", value: 25, display: "25 组（41.0%）" },
    ],
    caliber: "指标：orders_created · 维度：viewingMode · 筛选：kind=VIEWING · 时间：本月（示例数据）",
  },
];
