// 业务时区固定为 Asia/Shanghai（UTC+8，无夏令时），用固定偏移计算，避免依赖运行环境时区。
const OFFSET_MS = 8 * 60 * 60 * 1000;
const WEEK = ["日", "一", "二", "三", "四", "五", "六"];

export type ShParts = { date: string; time: string; weekday: number; y: number; m: number; d: number; hh: number; mm: number };

const pad = (n: number) => String(n).padStart(2, "0");

export function shParts(at: Date): ShParts {
  const t = new Date(at.getTime() + OFFSET_MS);
  const y = t.getUTCFullYear();
  const m = t.getUTCMonth() + 1;
  const d = t.getUTCDate();
  const hh = t.getUTCHours();
  const mm = t.getUTCMinutes();
  return { date: `${y}-${pad(m)}-${pad(d)}`, time: `${pad(hh)}:${pad(mm)}`, weekday: t.getUTCDay(), y, m, d, hh, mm };
}

/** "2026-12-06" + "15:00"（上海时间）→ Date */
export function shDate(date: string, time = "00:00"): Date {
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  return new Date(Date.UTC(y, m - 1, d, hh, mm) - OFFSET_MS);
}

export function addDays(date: string, days: number): string {
  return shParts(new Date(shDate(date).getTime() + days * 86400000)).date;
}

export function todaySh(now = new Date()): string {
  return shParts(now).date;
}

export function weekdayOf(date: string): number {
  return shParts(shDate(date, "12:00")).weekday;
}

/** 12月6日（周六） */
export function fmtDay(date: string, now = new Date()): string {
  const p = shParts(shDate(date, "12:00"));
  const today = todaySh(now);
  const rel = date === today ? "今天 " : date === addDays(today, 1) ? "明天 " : date === addDays(today, 2) ? "后天 " : "";
  return `${rel}${p.m}月${p.d}日（周${WEEK[p.weekday]}）`;
}

/** 12月6日（周六）15:00 */
export function fmtDateTime(at: Date, now = new Date()): string {
  const p = shParts(at);
  return `${fmtDay(p.date, now)}${p.time}`;
}

/** 给大模型的“现在”描述，用于解析“周六下午”这类相对时间 */
export function nowContext(now = new Date()): string {
  const p = shParts(now);
  return `${p.date} 周${WEEK[p.weekday]} ${p.time}（Asia/Shanghai）`;
}

export function fmtPrice(cents: number): string {
  return `¥${(cents / 100).toFixed(cents % 100 ? 2 : 0)}`;
}

/** 快捷选项里的日期写法：今天 / 明天 / 后天 / 12月9日（mock 解析器与大模型都能理解） */
export function dayLabel(date: string, now = new Date()): string {
  const today = todaySh(now);
  if (date === today) return "今天";
  if (date === addDays(today, 1)) return "明天";
  if (date === addDays(today, 2)) return "后天";
  const p = shParts(shDate(date, "12:00"));
  return `${p.m}月${p.d}日`;
}
