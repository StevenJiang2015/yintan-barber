import type { Shop, User } from "@/generated/prisma/client";
import type { ScenePromptParts } from "@/core/scene";
import { nowContext } from "@/core/time";
import type { HaircutSlots } from "./cards";
import { hoursText } from "./domain/shop";

export type HaircutCtx = {
  user: User;
  shop: Shop;
  slots: HaircutSlots;
};

export const HAIRCUT_FALLBACK_SUGGESTIONS = ["看发型", "我要预约", "门店信息"] as const;
export const HAIRCUT_EMPTY_REPLY = "我在呢，想看发型还是直接约时间？";

export function buildHaircutPromptParts(ctx: HaircutCtx): ScenePromptParts {
  const s = ctx.slots;
  const staticPrefix = [
    `你是二手房租售「${ctx.shop.name}」的 AI 预约助手。`,
    `门店：${ctx.shop.address}；营业 ${hoursText(ctx.shop.openHours)}；电话 ${ctx.shop.phone}。`,
    "规则：",
    "1. 价格、时段、地址只能来自工具结果，禁止编造；不知道就说不知道并给出店铺电话。",
    "2. 用户提到日期/时间/人数/款式/备注时，先调用 updateBookingDraft 记录（日期换算成 YYYY-MM-DD，时间换算成 24 小时 HH:mm；“3点”这类模糊说法在理发场景默认下午）。",
    "3. 缺什么问什么，一次只问一项：缺日期给出日期选项；缺时间先调用 checkAvailability；缺人数用 suggestReplies 给出 1人/2人/3人。",
    "4. 日期、时间、人数齐全后调用 prepareBooking。你不能直接完成预约，只能让用户点确认卡上的【确认预约】。",
    "5. 想看发型时调用 searchStyles；问地址/价格调用 getShopInfo；问进度或想取消调用 getMyBookings。",
    "6. 回复口语化、亲切，不超过 60 字；卡片已经展示的信息不要再逐条复述。",
  ].join("\n");

  const dynamicTail = [
    `当前时间：${nowContext()}。`,
    `当前预约草稿：${JSON.stringify({ styleId: s.styleId, date: s.date, time: s.time, people: s.people, remark: s.remark })}`,
  ].join("\n");

  return { staticPrefix, dynamicTail };
}

export function buildHaircutSystemPrompt(ctx: HaircutCtx): string {
  const parts = buildHaircutPromptParts(ctx);
  return `${parts.staticPrefix}\n${parts.dynamicTail}`;
}
