import { db } from "@/core/db";
import { addDays, dayLabel, shDate, todaySh, weekdayOf } from "@/core/time";
import type { RentalViewingMode, ViewingDaySchedule } from "../cards";
import { parseIsoDateUtc } from "./config";

/** 看房时长规则（实地 45 分钟 / 微信视频 30 分钟，30 分钟步长） */
export const VIEWING_DURATION_MIN: Record<RentalViewingMode, number> = {
  IN_PERSON: 45,
  VIDEO: 30,
};

/**
 * 时段卡片的统一网格时长：取各方式中最长的 45 分钟。
 * 实地与视频共用同一组时间点（同样的个数与最后一格），且任一格显示可约时，两种方式都一定可约；
 * 视频看房的实际占用时长仍按 30 分钟落单。
 */
export const VIEWING_GRID_DURATION_MIN = Math.max(...Object.values(VIEWING_DURATION_MIN));

const SLOT_STEP_MIN = 30;
const LEAD_MIN = 30;
const DEFAULT_HOURS: [string, string] = ["09:00", "18:00"];

function parseOpenWindow(openHours: unknown, weekday: number): [string, string] | null {
  if (!Array.isArray(openHours)) return DEFAULT_HOURS;
  const entry = openHours[weekday];
  if (entry === null) return null;
  if (Array.isArray(entry) && typeof entry[0] === "string" && typeof entry[1] === "string") {
    return [entry[0], entry[1]];
  }
  return DEFAULT_HOURS;
}

function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

function fmtMinutes(mins: number): string {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/** 给大模型的单日时段摘要：完整、紧凑、可直接引用，避免模型把截断样本当成全部 */
export type DaySlotSummary = {
  /** 当天可约的时间点个数 / 当天网格总数 */
  freeCount: number;
  totalSlots: number;
  /** 可约的**开始时间**区间（每 30 分钟一格，区间两端都可约），如 ["09:00–16:00"] */
  freeRanges: string[];
  /** 网格内不可约的开始时间（已被预约、已过时间或与已有预约重叠） */
  unavailableTimes: string[];
};

/** 纯函数：把一天的时间点压缩成连续可约区间 + 不可约清单 */
export function summarizeDaySlots(slots: readonly { time: string; available: boolean }[]): DaySlotSummary {
  const freeRanges: string[] = [];
  let runStart: string | null = null;
  let prevMin = -1;
  let prevTime = "";
  const flush = () => {
    if (runStart === null) return;
    freeRanges.push(runStart === prevTime ? runStart : `${runStart}\u2013${prevTime}`);
    runStart = null;
  };
  for (const s of slots) {
    const m = toMinutes(s.time);
    if (s.available) {
      if (runStart !== null && m - prevMin !== SLOT_STEP_MIN) flush();
      if (runStart === null) runStart = s.time;
      prevMin = m;
      prevTime = s.time;
    } else {
      flush();
    }
  }
  flush();
  return {
    freeCount: slots.filter((s) => s.available).length,
    totalSlots: slots.length,
    freeRanges,
    unavailableTimes: slots.filter((s) => !s.available).map((s) => s.time),
  };
}

/**
 * 校验某天某开始时间是否落在顾问可约网格内（开始时间在营业窗内、与开门时间对齐到 30 分钟步长、且留足 45 分钟）。
 * 用于签发确认卡前的服务端复核：禁止通过大模型或伪造请求预约营业时间之外的时段。
 */
export function isViewingSlotInGrid(openHours: unknown, isoDate: string, time: string): boolean {
  if (!/^\d{2}:\d{2}$/.test(time)) return false;
  const win = parseOpenWindow(openHours, weekdayOf(isoDate));
  if (!win) return false;
  const startM = toMinutes(win[0]);
  const endM = toMinutes(win[1]);
  const m = toMinutes(time);
  return m >= startM && m + VIEWING_GRID_DURATION_MIN <= endM && (m - startM) % SLOT_STEP_MIN === 0;
}

/** 检测某套房在目标日期是否有已确认/在住的租客（用于提示建议改约微信视频带看） */
export async function hasActiveTenantOnDate(propertyId: string, isoDate: string): Promise<boolean> {
  const dayStart = parseIsoDateUtc(isoDate);
  const nextDay = parseIsoDateUtc(addDays(isoDate, 1));
  const hit = await db.propertyOrder.findFirst({
    where: {
      kind: "STAY",
      propertyId,
      status: { in: ["CONFIRMED", "CHECKED_IN"] },
      checkIn: { lt: nextDay },
      checkOut: { gt: dayStart },
    },
    select: { id: true },
  });
  return Boolean(hit);
}

/** 获取商户默认活跃带看顾问（若无则自动兜底创建一个默认带看人） */
export async function getDefaultViewingStaff(providerId: string) {
  const existing = await db.viewingStaff.findFirst({
    where: { providerId, active: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  if (existing) return existing;
  return db.viewingStaff.create({
    data: {
      providerId,
      name: "专属置业顾问",
      openHours: Array.from({ length: 7 }, () => DEFAULT_HOURS),
      active: true,
    },
  });
}

/**
 * 查询某套房未来 7 天（含今天）的可约看房时段：
 * - 基于商户带看人 ViewingStaff 的已有 PENDING/CONFIRMED 看房单计算冲突；
 * - 检测该房源未来 7 天每日是否有在住租客，若有则在卡片显式提示并默认推荐 30 分钟微信视频带看。
 */
export async function getViewingSchedule(params: {
  propertyId: string;
  providerId: string;
  mode?: RentalViewingMode;
  days?: number;
  now?: Date;
}): Promise<{
  staffId: string;
  staffName: string;
  defaultMode: RentalViewingMode;
  occupiedNotice?: string;
  schedule: ViewingDaySchedule[];
}> {
  const now = params.now ?? new Date();
  const daysCount = Math.min(14, Math.max(1, params.days ?? 7));
  const today = todaySh(now);
  const staff = await getDefaultViewingStaff(params.providerId);

  const rangeStart = shDate(today, "00:00");
  const rangeEnd = shDate(addDays(today, daysCount), "00:00");

  const [busyViewings, activeStays] = await Promise.all([
    db.propertyOrder.findMany({
      where: {
        kind: "VIEWING",
        staffId: staff.id,
        status: { in: ["PENDING", "CONFIRMED"] },
        startAt: { lt: rangeEnd },
        endAt: { gt: rangeStart },
      },
      select: { startAt: true, endAt: true },
    }),
    db.propertyOrder.findMany({
      where: {
        kind: "STAY",
        propertyId: params.propertyId,
        status: { in: ["CONFIRMED", "CHECKED_IN"] },
        checkIn: { lt: parseIsoDateUtc(addDays(today, daysCount)) },
        checkOut: { gt: parseIsoDateUtc(today) },
      },
      select: { checkIn: true, checkOut: true },
    }),
  ]);

  const stayDateSpans = activeStays
    .filter((s) => s.checkIn && s.checkOut)
    .map((s) => ({
      start: s.checkIn!.toISOString().slice(0, 10),
      end: s.checkOut!.toISOString().slice(0, 10),
    }));

  // 时间点网格对实地 / 视频统一（按最长 45 分钟留位）；params.mode 只影响默认选中的看房方式
  const durationMin = VIEWING_GRID_DURATION_MIN;
  const earliestMs = now.getTime() + LEAD_MIN * 60_000;

  let anyOccupied = false;
  const schedule: ViewingDaySchedule[] = [];

  for (let i = 0; i < daysCount; i++) {
    const date = addDays(today, i);
    const nextDate = addDays(date, 1);
    const occupiedByTenant = stayDateSpans.some((s) => date < s.end && s.start < nextDate);
    if (occupiedByTenant) anyOccupied = true;

    const win = parseOpenWindow(staff.openHours, weekdayOf(date));
    const slots: { time: string; available: boolean }[] = [];

    if (win) {
      const startM = toMinutes(win[0]);
      const endM = toMinutes(win[1]);
      for (let m = startM; m + durationMin <= endM; m += SLOT_STEP_MIN) {
        const hhmm = fmtMinutes(m);
        const slotStart = shDate(date, hhmm);
        const slotEnd = new Date(slotStart.getTime() + durationMin * 60_000);
        const inFuture = slotStart.getTime() >= earliestMs;
        const overlaps = busyViewings.some(
          (b) => b.startAt && b.endAt && b.startAt.getTime() < slotEnd.getTime() && slotStart.getTime() < b.endAt.getTime(),
        );
        slots.push({ time: hhmm, available: inFuture && !overlaps });
      }
    }

    const freeCount = slots.filter((s) => s.available).length;
    const status = freeCount === 0 ? "已满" : freeCount <= 3 ? "紧张" : "可约";
    schedule.push({
      date,
      label: dayLabel(date, now),
      shortDate: date.slice(5).replace("-", "/"),
      occupiedByTenant,
      status,
      slots,
    });
  }

  const defaultMode: RentalViewingMode = params.mode ?? (anyOccupied ? "VIDEO" : "IN_PERSON");
  const occupiedNotice = anyOccupied
    ? "该房源近几日有在住租客，建议优先预约 30 分钟微信视频带看，或选择无住客日期实地看房。"
    : undefined;

  return {
    staffId: staff.id,
    staffName: staff.name,
    defaultMode,
    occupiedNotice,
    schedule,
  };
}
