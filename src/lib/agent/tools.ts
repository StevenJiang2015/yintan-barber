import type OpenAI from "openai";
import { z } from "zod";
import { db } from "../db";
import type { Card, StyleItem } from "../cards";
import type { Slots } from "../conversation";
import { imageUrl } from "../images";
import { getShop, toShopInfo } from "../shop";
import { dayLabel, fmtDay, fmtPrice } from "../time";
import { checkDate, listFreeTimes } from "../booking/availability";
import { proposeBooking, resolveService } from "../booking/service";
import { bookingInclude, toBookingView } from "../booking/view";
import type { Shop, Style, Service, User } from "@/generated/prisma/client";

// Agent 工具：全部为只读查询或“生成确认卡”。没有任何工具能创建/修改预约——预约只能由用户点击确认卡触发。
// 卡片由工具生成（数据来自数据库），模型只拿到精简的结果文本用于组织回复。

export type ToolCtx = { user: User; shop: Shop; slots: Slots };
export type ToolOutput = { result: unknown; cards?: Card[]; suggestions?: string[] };

export function toStyleItem(s: Style & { service: Service }): StyleItem {
  return {
    id: s.id,
    title: s.title,
    img: imageUrl(s.imageKeys[0] ?? `styles/${s.id}.jpg`, 400, s.title),
    priceText: `${fmtPrice(s.service.priceCents)} 起`,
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
  return { items: ranked.slice(0, opts.take ?? 3).map(toStyleItem), total: styles.length };
}

async function durationFor(ctx: ToolCtx, people: number) {
  const { service } = await resolveService(ctx.shop.id, ctx.slots.styleId, ctx.slots.gender);
  return service.durationMin * people;
}

/** 从可约时间中挑 4 个分散的作为快捷选项 */
function spread(times: string[], n = 4) {
  if (times.length <= n) return times;
  return Array.from({ length: n }, (_, i) => times[Math.round((i * (times.length - 1)) / (n - 1))]);
}

const searchStylesArgs = z.object({ gender: z.enum(["male", "female"]).optional(), keywords: z.array(z.string()).optional() });
const availabilityArgs = z.object({ date: z.string(), people: z.number().int().min(1).max(10).optional() });
const draftArgs = z.object({
  styleId: z.string().optional(),
  date: z.string().optional(),
  time: z.string().regex(/^\d{2}:\d{2}$/, "时间格式应为 HH:mm").optional(),
  people: z.number().int().min(1).max(10).optional(),
  remark: z.string().max(100).optional(),
});
const suggestArgs = z.object({ options: z.array(z.string().max(16)).min(1).max(4) });

export const executors: Record<string, (ctx: ToolCtx, args: unknown) => Promise<ToolOutput>> = {
  async searchStyles(ctx, raw) {
    const args = searchStylesArgs.parse(raw ?? {});
    if (args.gender) ctx.slots.gender = args.gender;
    const { items, total } = await findStyles(ctx.shop.id, { gender: args.gender, keywords: args.keywords });
    return {
      result: { shown: items.map((i) => ({ id: i.id, title: i.title, price: i.priceText, tags: i.tags })), total },
      cards: [{ type: "styles", items, gender: args.gender, total }],
    };
  },

  async getShopInfo(ctx) {
    const services = await db.service.findMany({ where: { shopId: ctx.shop.id, active: true }, orderBy: { priceCents: "asc" } });
    const info = toShopInfo(ctx.shop);
    return {
      result: { ...info, services: services.map((s) => `${s.name} ${fmtPrice(s.priceCents)} 起，约 ${s.durationMin} 分钟`) },
      cards: [{ type: "shop", shop: info }],
    };
  },

  async checkAvailability(ctx, raw) {
    const args = availabilityArgs.parse(raw);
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

  async updateBookingDraft(ctx, raw) {
    const args = draftArgs.parse(raw ?? {});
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

  async prepareBooking(ctx) {
    const r = await proposeBooking(ctx.user, ctx.slots);
    if (!r.ok) return { result: { error: r.error } };
    return { result: { ok: true, note: "已展示确认卡，请用户核对后点击【确认预约】" }, cards: [r.card] };
  },

  async getMyBookings(ctx) {
    const list = await db.booking.findMany({
      where: { userId: ctx.user.id },
      include: bookingInclude,
      orderBy: { startAt: "desc" },
      take: 3,
    });
    const views = list.map((b) => toBookingView(b));
    return {
      result: views.length ? views.map((v) => `${v.bookingNo} ${v.startText} ${v.statusText}`) : "没有预约记录",
      cards: views.map((v) => ({ type: "booking_status" as const, booking: v })),
    };
  },

  async suggestReplies(_ctx, raw) {
    const args = suggestArgs.parse(raw);
    return { result: "ok", suggestions: args.options };
  },
};

export const toolDefs: OpenAI.ChatCompletionTool[] = [
  {
    type: "function",
    function: {
      name: "searchStyles",
      description: "按性别和关键词（如 短发、纹理、烫、清爽、显年轻）从店铺发型库检索，向用户展示 3 款发型卡片",
      parameters: {
        type: "object",
        properties: {
          gender: { type: "string", enum: ["male", "female"], description: "为谁理发；不确定就不传" },
          keywords: { type: "array", items: { type: "string" }, description: "用户描述中的发型关键词" },
        },
      },
    },
  },
  {
    type: "function",
    function: { name: "getShopInfo", description: "查询门店地址、电话、营业时间、服务项目和价格，并展示门店卡片", parameters: { type: "object", properties: {} } },
  },
  {
    type: "function",
    function: {
      name: "checkAvailability",
      description: "查询某天可预约的时间，并自动给用户展示时间快捷选项",
      parameters: {
        type: "object",
        properties: { date: { type: "string", description: "YYYY-MM-DD" }, people: { type: "integer" } },
        required: ["date"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "updateBookingDraft",
      description: "用户提到款式/日期/时间/人数/备注时调用，记录到预约草稿，返回仍缺少的字段",
      parameters: {
        type: "object",
        properties: {
          styleId: { type: "string" },
          date: { type: "string", description: "YYYY-MM-DD" },
          time: { type: "string", description: "HH:mm，24 小时制" },
          people: { type: "integer" },
          remark: { type: "string" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "prepareBooking",
      description: "草稿中日期、时间、人数齐全后调用，生成预约确认卡让用户核对并点击确认。你无法直接完成预约。",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: { name: "getMyBookings", description: "查询用户最近的预约及状态（用户问进度、想取消时使用）", parameters: { type: "object", properties: {} } },
  },
  {
    type: "function",
    function: {
      name: "suggestReplies",
      description: "给用户 2-4 个一键回复选项（如 1人/2人/3人），每个不超过 8 个字",
      parameters: { type: "object", properties: { options: { type: "array", items: { type: "string" } } }, required: ["options"] },
    },
  },
];

export async function loadToolCtx(user: User, slots: Slots): Promise<ToolCtx> {
  return { user, shop: await getShop(), slots };
}
