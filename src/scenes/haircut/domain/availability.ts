import { db } from "@/core/db";
import type { Prisma } from "@/generated/prisma/client";
import { addDays, dayLabel, shDate, shParts, todaySh, weekdayOf } from "@/core/time";
import type { ScheduleDay } from "../cards";
import type { OpenHours } from "./shop";
import { BOOKING_WINDOW_DAYS, LEAD_MINUTES } from "../workflow";

export { BOOKING_WINDOW_DAYS, LEAD_MINUTES };
const ACTIVE = ["PENDING", "CONFIRMED"] as const;

type Db = typeof db | Prisma.TransactionClient;
type ShopLike = { id: string; openHours: unknown; slotMinutes: number };

/** 校验日期：YYYY-MM-DD、今天起 14 天内、当天营业 */
export function checkDate(shop: ShopLike, date: string, now = new Date()): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return "日期格式应为 YYYY-MM-DD";
  const today = todaySh(now);
  if (date < today) return "不能预约过去的日期";
  if (date > addDays(today, BOOKING_WINDOW_DAYS)) return `只能预约 ${BOOKING_WINDOW_DAYS} 天内的时间`;
  if (!(shop.openHours as OpenHours)[weekdayOf(date)]) return "店铺当天休息";
  return null;
}

/** 某天可约的开始时间（HH:mm）。规则：营业时间切片 − 已占用（PENDING/CONFIRMED）− 当前时间 30 分钟内 */
export async function listFreeTimes(shop: ShopLike, date: string, durationMin: number, now = new Date(), tx: Db = db): Promise<string[]> {
  if (checkDate(shop, date, now)) return [];
  const [open, close] = (shop.openHours as OpenHours)[weekdayOf(date)]!;
  const dayStart = shDate(date, open);
  const dayEnd = shDate(date, close);
  const [stylists, bookings] = await Promise.all([
    tx.stylist.findMany({ where: { shopId: shop.id, active: true }, select: { id: true } }),
    tx.booking.findMany({
      where: { shopId: shop.id, status: { in: [...ACTIVE] }, startAt: { lt: dayEnd }, endAt: { gt: dayStart } },
      select: { stylistId: true, startAt: true, endAt: true },
    }),
  ]);
  const step = shop.slotMinutes * 60000;
  const dur = durationMin * 60000;
  const earliest = now.getTime() + LEAD_MINUTES * 60000;
  const result: string[] = [];
  for (let t = dayStart.getTime(); t + dur <= dayEnd.getTime(); t += step) {
    if (t < earliest) continue;
    const end = t + dur;
    const free = stylists.some((s) => !bookings.some((b) => b.stylistId === s.id && b.startAt.getTime() < end && b.endAt.getTime() > t));
    if (free) result.push(new Date(t + 8 * 3600000).toISOString().slice(11, 16));
  }
  return result;
}

/** 找一位该时段空闲的理发师（并发下最终由数据库排他约束兜底） */
export async function findFreeStylist(tx: Db, shopId: string, start: Date, end: Date): Promise<string | null> {
  const stylists = await tx.stylist.findMany({ where: { shopId, active: true }, orderBy: { id: "asc" } });
  for (const s of stylists) {
    const clash = await tx.booking.count({
      where: { stylistId: s.id, status: { in: [...ACTIVE] }, startAt: { lt: end }, endAt: { gt: start } },
    });
    if (!clash) return s.id;
  }
  return null;
}

/** 营业时间内判断（用于确认前的最终校验） */
export function withinHours(shop: ShopLike, date: string, time: string, durationMin: number): boolean {
  const hours = (shop.openHours as OpenHours)[weekdayOf(date)];
  if (!hours) return false;
  const start = shDate(date, time).getTime();
  return start >= shDate(date, hours[0]).getTime() && start + durationMin * 60000 <= shDate(date, hours[1]).getTime();
}

const DISPLAY_TIMES = ["09:30", "10:30", "14:00", "15:00", "16:30", "19:00"] as const;

/** 构建未来 3 天的可视化排期（用于对话内“选择到店时间”卡片，数据均来自真实可用时段） */
export async function buildThreeDaySchedule(shop: ShopLike, durationMin: number, now = new Date()): Promise<ScheduleDay[]> {
  const today = todaySh(now);
  const dates = [today, addDays(today, 1), addDays(today, 2)];
  return Promise.all(
    dates.map(async (date) => {
      const free = await listFreeTimes(shop, date, durationMin, now);
      const freeSet = new Set(free);
      const p = shParts(shDate(date, "12:00"));
      const shortDate = `${String(p.m).padStart(2, "0")}/${String(p.d).padStart(2, "0")}`;
      const slots = DISPLAY_TIMES.filter((t) => withinHours(shop, date, t, durationMin)).map((time) => ({
        time,
        available: freeSet.has(time),
      }));
      const availCount = slots.filter((s) => s.available).length;
      const status: ScheduleDay["status"] = availCount === 0 ? "已满" : availCount <= 3 ? "紧张" : "可约";
      return { date, label: dayLabel(date, now), shortDate, status, slots };
    }),
  );
}
