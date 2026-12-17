import { z } from "zod";
import type { Service, Style, User } from "@/generated/prisma/client";
import { createSuggestRepliesTool, defineTool, type ToolDef, type ToolFacts } from "@/core/agent/tool";
import { db } from "@/core/db";
import { imageUrl } from "@/core/images";
import { dayLabel, fmtDay, fmtPrice } from "@/core/time";
import type { HaircutMessageCard as Card, HaircutSlots, StyleItem } from "./cards";
import { checkDate, listFreeTimes } from "./domain/availability";
import { proposeBooking, resolveService } from "./domain/booking";
import { getShop, toShopInfo } from "./domain/shop";
import { bookingInclude, toBookingView } from "./domain/view";
import type { HaircutCtx } from "./prompt";

// 理发预约场景工具：全部由 defineTool 定义，Zod schema 是唯一参数定义来源（同时用于服务端校验与自动导出 JSON Schema）。

export function toStyleItem(s: Style & { service: Service }): StyleItem {
  return {
    id: s.id,
    title: s.title,
    img: imageUrl(s.imageKeys[0] ?? `styles/${s.id}.jpg`, 400, s.title),
    priceText: `${fmtPrice(s.service.priceCents)} 起`,
    durationMin: s.service.durationMin,
    serviceName: s.service.name,
    tags: s.tags,
    gender: s.gender,
    description: s.description,
  };
}

export async function findStyles(shopId: string, opts: { gender?: string; keywords?: string[]; take?: number }) {
  const styles = await db.style.findMany({
    where: { shopId, active: true, ...(opts.gender ? { gender: { in: [opts.gender, "unisex"] } } : {}) },
    include: { service: true },
    orderBy: { sort: "asc" },
  });
  const kw = (opts.keywords ?? []).filter(Boolean);
  const score = (s: Style) => kw.reduce((n, k) => n + (s.title.includes(k) || s.tags.some((t) => t.includes(k) || k.includes(t)) ? 1 : 0), 0);
  const ranked = kw.length ? [...styles].sort((a, b) => score(b) - score(a)) : styles;
  const shown = ranked.slice(0, opts.take ?? 3);
  return { items: shown.map(toStyleItem), priceCents: shown.map((s) => s.service.priceCents), total: styles.length };
}

async function durationFor(ctx: HaircutCtx, people: number) {
  const { service } = await resolveService(ctx.shop.id, ctx.slots.styleId, ctx.slots.gender);
  return service.durationMin * people;
}

/** 从可约时间中挑 n 个均匀分散的作为快捷选项 */
function spread(times: string[], n = 4) {
  if (times.length <= n) return times;
  return Array.from({ length: n }, (_, i) => times[Math.round((i * (times.length - 1)) / (n - 1))]);
}

export const searchStylesTool = defineTool({
  name: "searchStyles",
  description: "按性别和关键词（如 短发、纹理、烫、清爽、显年轻）从店铺发型库检索，向用户展示 3 款发型卡片",
  // 会写入草稿 slots.gender，必须归为 draft（顺序执行），避免与并发的 read 工具竞争
  kind: "draft",
  schema: z.object({
    gender: z.enum(["male", "female"]).optional().describe("为谁理发；不确定就不传"),
    keywords: z.array(z.string()).optional().describe("用户描述中的发型关键词"),
  }),
  async run(ctx: HaircutCtx, args): Promise<{ result: unknown; cards: Card[]; facts: ToolFacts }> {
    if (args.gender) ctx.slots.gender = args.gender;
    const { items, priceCents, total } = await findStyles(ctx.shop.id, { gender: args.gender, keywords: args.keywords });
    return {
      result: { shown: items.map((i) => ({ id: i.id, title: i.title, price: i.priceText, tags: i.tags })), total },
      cards: [{ type: "styles", items, gender: args.gender, total }],
      facts: { amountsCents: priceCents },
    };
  },
});

export const getShopInfoTool = defineTool({
  name: "getShopInfo",
  description: "查询门店地址、电话、营业时间、服务项目和价格，并展示门店卡片",
  kind: "read",
  schema: z.object({}),
  async run(ctx: HaircutCtx): Promise<{ result: unknown; cards: Card[]; facts: ToolFacts }> {
    const services = await db.service.findMany({ where: { shopId: ctx.shop.id, active: true }, orderBy: { priceCents: "asc" } });
    const info = toShopInfo(ctx.shop);
    return {
      result: { ...info, services: services.map((s) => `${s.name} ${fmtPrice(s.priceCents)} 起，约 ${s.durationMin} 分钟`) },
      cards: [{ type: "shop", shop: info }],
      facts: { amountsCents: services.map((s) => s.priceCents) },
    };
  },
});

export const checkAvailabilityTool = defineTool({
  name: "checkAvailability",
  description: "查询某天可预约的时间，并自动给用户展示时间快捷选项",
  // 会写入草稿 slots.date，必须归为 draft（顺序执行）
  kind: "draft",
  schema: z.object({
    date: z.string().describe("YYYY-MM-DD"),
    people: z.number().int().min(1).max(10).optional().describe("预约人数"),
  }),
  async run(ctx: HaircutCtx, args) {
    const err = checkDate(ctx.shop, args.date);
    if (err) return { result: { error: err } };
    ctx.slots.date = args.date;
    const people = args.people ?? ctx.slots.people ?? 1;
    const times = await listFreeTimes(ctx.shop, args.date, await durationFor(ctx, people));
    const label = dayLabel(args.date);
    return {
      result: { date: args.date, day: fmtDay(args.date), freeTimes: times, note: times.length ? undefined : "当天已约满" },
      suggestions: times.length ? spread(times).map((t) => `${label} ${t}`) : ["看看明天", "看看后天"],
    };
  },
});

export const updateBookingDraftTool = defineTool({
  name: "updateBookingDraft",
  description: "用户提到款式/日期/时间/人数/备注时调用，记录到预约草稿，返回仍缺少的字段",
  kind: "draft",
  schema: z.object({
    styleId: z.string().optional().describe("款式 ID"),
    date: z.string().optional().describe("YYYY-MM-DD"),
    time: z.string().regex(/^\d{2}:\d{2}$/, "时间格式应为 HH:mm").optional().describe("HH:mm，24 小时制"),
    people: z.number().int().min(1).max(10).optional().describe("预约人数"),
    remark: z.string().max(100).optional().describe("备注"),
  }),
  async run(ctx: HaircutCtx, args) {
    if (args.styleId && !(await db.style.findFirst({ where: { id: args.styleId, shopId: ctx.shop.id, active: true } }))) {
      return { result: { error: "款式不存在" } };
    }
    if (args.date) {
      const err = checkDate(ctx.shop, args.date);
      if (err) return { result: { error: err } };
    }
    if (args.people && args.people > ctx.shop.maxPeople) return { result: { error: `单次最多 ${ctx.shop.maxPeople} 人` } };
    Object.assign(ctx.slots, Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined)));
    const { styleId, date, time, people, remark } = ctx.slots;
    const missing = [!date && "date", !time && "time", !people && "people"].filter(Boolean);
    return { result: { draft: { styleId, date, time, people, remark }, missing } };
  },
});

export const prepareBookingTool = defineTool({
  name: "prepareBooking",
  description: "草稿中日期、时间、人数齐全后调用，生成预约确认卡让用户核对并点击确认。你无法直接完成预约。",
  kind: "propose",
  schema: z.object({}),
  async run(ctx: HaircutCtx): Promise<{ result: unknown; cards?: Card[]; facts?: ToolFacts }> {
    const r = await proposeBooking(ctx.user, ctx.slots, ctx.shop.id);
    if (!r.ok) return { result: { error: r.error } };
    return {
      result: { ok: true, note: "已展示确认卡，请用户核对后点击【确认预约】" },
      cards: [r.card],
      facts: { amountsCents: [r.unitPriceCents, r.priceCents] },
    };
  },
});

export const getMyBookingsTool = defineTool({
  name: "getMyBookings",
  description: "查询用户最近的预约及状态（用户问进度、想取消时使用）",
  kind: "read",
  schema: z.object({}),
  async run(ctx: HaircutCtx): Promise<{ result: unknown; cards: Card[] }> {
    // 进行中的预约（待确认/已确认且未结束）优先，其后才是历史记录，避免被更晚开始的已取消/已完成记录挤掉
    const [upcoming, history] = await Promise.all([
      db.booking.findMany({
        where: { userId: ctx.user.id, status: { in: ["PENDING", "CONFIRMED"] }, endAt: { gt: new Date() } },
        include: bookingInclude,
        orderBy: { startAt: "asc" },
        take: 3,
      }),
      db.booking.findMany({
        where: { userId: ctx.user.id },
        include: bookingInclude,
        orderBy: { startAt: "desc" },
        take: 6,
      }),
    ]);
    const seen = new Set(upcoming.map((b) => b.id));
    const list = [...upcoming, ...history.filter((b) => !seen.has(b.id))].slice(0, 3);
    const views = list.map((b) => toBookingView(b));
    return {
      result: views.length ? views.map((v) => `${v.bookingNo} ${v.startText} ${v.statusText}`) : "没有预约记录",
      cards: views.map((v) => ({ type: "booking_status" as const, booking: v })),
    };
  },
});

export const suggestRepliesTool = createSuggestRepliesTool<HaircutCtx, Card>();

export const haircutTools: readonly ToolDef<HaircutCtx, Card>[] = [
  searchStylesTool,
  getShopInfoTool,
  checkAvailabilityTool,
  updateBookingDraftTool,
  prepareBookingTool,
  getMyBookingsTool,
  suggestRepliesTool,
];

export async function loadHaircutCtx(user: User, slots: HaircutSlots): Promise<HaircutCtx> {
  return { user, shop: await getShop(), slots };
}
