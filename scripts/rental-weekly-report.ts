import "dotenv/config";
import { db } from "../src/core/db";
import { isOffHoursSh } from "../src/scenes/rental/domain/events";
import { shParts } from "../src/core/time";

// P0-5 只读「本周 AI 值班战报」脚本：
//   npm run rental:report:weekly -- --provider provider-yintan-haian [--days 7]

const SOURCE_LABELS: Readonly<Record<string, string>> = {
  dy: "抖音",
  xhs: "小红书",
  sph: "视频号",
  pyq: "朋友圈",
  wx: "微信私聊",
  other: "其他渠道",
  unknown: "未标记来源",
};

function parseArgs(argv: string[]) {
  let providerId = "";
  let days = 7;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--provider" && argv[i + 1]) {
      providerId = argv[++i].trim();
    } else if (argv[i] === "--days" && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (Number.isInteger(n) && n >= 1 && n <= 90) days = n;
    }
  }
  return { providerId, days };
}

function fmtShDate(dt: Date): string {
  return shParts(dt).date;
}

async function main() {
  const { providerId, days } = parseArgs(process.argv.slice(2));
  if (!providerId) {
    console.error("用法：npm run rental:report:weekly -- --provider <providerId> [--days 7]");
    process.exit(1);
  }

  const provider = await db.provider.findUnique({
    where: { id: providerId },
    select: { id: true, name: true },
  });
  if (!provider) {
    console.error(`❌ 未找到商户：${providerId}`);
    process.exit(1);
  }

  const now = new Date();
  const since = new Date(now.getTime() - days * 24 * 3600_000);

  const [events, orders] = await Promise.all([
    db.rentalEvent.findMany({
      where: { providerId, createdAt: { gte: since } },
      select: { actorKey: true, propertyId: true, type: true, source: true, payload: true, createdAt: true },
    }),
    db.propertyOrder.findMany({
      where: { providerId, createdAt: { gte: since } },
      select: { kind: true, intent: true, status: true, createdAt: true },
    }),
  ]);

  const actors = new Set<string>();
  const nightActors = new Set<string>();
  const sourceActors = new Map<string, Set<string>>();
  const propScores = new Map<string, { imp: number; det: number; cmp: number; vplay: number; score: number }>();
  const demandCounts = new Map<string, number>();

  for (const e of events) {
    actors.add(e.actorKey);
    if (isOffHoursSh(e.createdAt)) nightActors.add(e.actorKey);

    const srcKey = e.source || "unknown";
    if (!sourceActors.has(srcKey)) sourceActors.set(srcKey, new Set());
    sourceActors.get(srcKey)!.add(e.actorKey);

    if (e.propertyId) {
      const s = propScores.get(e.propertyId) ?? { imp: 0, det: 0, cmp: 0, vplay: 0, score: 0 };
      if (e.type === "PROPERTY_IMPRESSION") {
        s.imp += 1;
        s.score += 1;
      } else if (e.type === "PROPERTY_DETAIL") {
        s.det += 1;
        s.score += 3;
      } else if (e.type === "PROPERTY_COMPARE") {
        s.cmp += 1;
        s.score += 3;
      } else if (e.type === "VIDEO_PLAY") {
        s.vplay += 1;
        s.score += 5;
      }
      propScores.set(e.propertyId, s);
    }

    if (e.type === "DEMAND_UPDATED" && e.payload && typeof e.payload === "object") {
      const p = e.payload as Record<string, unknown>;
      if (typeof p.bedrooms === "number") demandCounts.set(`${p.bedrooms}居`, (demandCounts.get(`${p.bedrooms}居`) ?? 0) + 1);
      if (p.hasElevator === true) demandCounts.set("要电梯", (demandCounts.get("要电梯") ?? 0) + 1);
      if (p.hasCentralHeating === true) demandCounts.set("集中供暖", (demandCounts.get("集中供暖") ?? 0) + 1);
      if (p.seaView === true) demandCounts.set("看海", (demandCounts.get("看海") ?? 0) + 1);
      if (typeof p.maxBudgetWan === "number") {
        demandCounts.set(`预算≤${p.maxBudgetWan}万`, (demandCounts.get(`预算≤${p.maxBudgetWan}万`) ?? 0) + 1);
      }
    }
  }

  const topPropIds = Array.from(propScores.entries())
    .sort((a, b) => b[1].score - a[1].score)
    .slice(0, 3)
    .map(([id]) => id);

  const propRows = topPropIds.length
    ? await db.property.findMany({
        where: { id: { in: topPropIds }, providerId },
        select: { id: true, title: true },
      })
    : [];
  const titleById = new Map(propRows.map((r) => [r.id, r.title]));

  const viewingOrders = orders.filter((o) => o.kind === "VIEWING").length;
  const stayOrders = orders.filter((o) => o.kind === "STAY").length;
  const confirmedOrders = orders.filter((o) => ["CONFIRMED", "CHECKED_IN", "COMPLETED"].includes(o.status)).length;
  const completedOrders = orders.filter((o) => o.status === "COMPLETED").length;

  const nightPct = actors.size > 0 ? Math.round((nightActors.size / actors.size) * 100) : 0;
  const sourceSummary = Array.from(sourceActors.entries())
    .sort((a, b) => b[1].size - a[1].size)
    .map(([k, set]) => `${SOURCE_LABELS[k] ?? k} ${set.size}人`)
    .join(" / ");
  const topPropsText = topPropIds.length
    ? topPropIds
        .map((id, i) => {
          const s = propScores.get(id)!;
          return `  ${i + 1}. ${titleById.get(id) ?? id}（曝光${s.imp} / 详情${s.det} / 视频${s.vplay}）`;
        })
        .join("\n")
    : "  暂无房源互动数据";
  const topDemandsText = Array.from(demandCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([k, c]) => `${k}(${c})`)
    .join("、");

  console.log(`\n📊 【${provider.name} · 近 ${days} 天 AI 值班战报】（${fmtShDate(since)} ～ ${fmtShDate(now)}）`);
  console.log("────────────────────────────────────────");
  console.log(`👥 活跃访客：${actors.size} 人（其中夜间/非工作时段 20:00–08:00：${nightActors.size} 人，占比 ${nightPct}%）`);
  console.log(`📣 渠道来源：${sourceSummary || "暂无数据"}`);
  console.log(`📝 新增意向：共 ${orders.length} 单（看房 ${viewingOrders} / 短租 ${stayOrders}；已确认 ${confirmedOrders} / 已完成 ${completedOrders}）`);
  console.log(`🔥 热度 Top 3：\n${topPropsText}`);
  console.log(`🎯 高频需求：${topDemandsText || "暂无数据"}`);
  console.log("────────────────────────────────────────");
  console.log("可直接复制发给老板的精简微信文案：\n");
  console.log(
    `老板您好，这是本店近${days}天 AI 值班战报（${fmtShDate(since)}–${fmtShDate(now)}）：\n` +
      `• 共接待 ${actors.size} 位访客，其中夜间/非工作时段 ${nightActors.size} 位（${nightPct}%）；\n` +
      `• 产生 ${orders.length} 组新意向单（看房 ${viewingOrders} / 短租 ${stayOrders}，已确认 ${confirmedOrders}）；\n` +
      `• 最受关注：${topPropIds[0] ? (titleById.get(topPropIds[0]) ?? "—") : "待积累"}；\n` +
      `• 客户高频偏好：${topDemandsText || "待积累"}。`,
  );
}

main()
  .catch((err) => {
    console.error("生成战报失败：", err);
    process.exit(1);
  })
  .finally(async () => {
    await db.$disconnect();
  });
