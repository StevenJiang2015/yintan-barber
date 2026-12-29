import { z } from "zod";

// 房产配置 Schema 与时区安全的 ISO 日期纯函数（专门用于 PostgreSQL @db.Date 字段，杜绝 UTC+8 偏移差一天）

export const saleConfigSchema = z.object({
  listPriceWan: z.number().positive(),
  unitPricePerSqm: z.number().positive().optional(),
  propertyRights: z.string().default("70年大产权"),
  taxNote: z.string().default(""),
  negotiable: z.boolean().default(true),
});

export type SaleConfig = z.infer<typeof saleConfigSchema>;

export const seasonalRateSchema = z.object({
  name: z.string(),
  months: z.array(z.number().int().min(1).max(12)),
  dailyCents: z.number().int().positive(),
});

export const specialDateRateSchema = z.object({
  name: z.string(),
  start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  end: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  dailyCents: z.number().int().positive(),
});

export const durationDiscountSchema = z.object({
  minDays: z.number().int().min(1),
  rate: z.number().gt(0).lte(1),
  label: z.string(),
});

export const rentConfigSchema = z.object({
  minStayDays: z.number().int().min(1).max(90).default(2),
  depositCents: z.number().int().min(0).default(100000),
  utilityNote: z.string().default("水电燃气按民用表自理"),
  baseDailyCents: z.number().int().positive(),
  seasonalDailyRates: z.array(seasonalRateSchema).default([]),
  specialDateRates: z.array(specialDateRateSchema).default([]),
  durationDiscounts: z.array(durationDiscountSchema).default([]),
});

export type RentConfig = z.infer<typeof rentConfigSchema>;

export function parseSaleConfig(raw: unknown): SaleConfig | null {
  if (!raw) return null;
  const parsed = saleConfigSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export function parseRentConfig(raw: unknown): RentConfig | null {
  if (!raw) return null;
  const parsed = rentConfigSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** "2026-12-17" → UTC 午夜 Date，用于写入/查询 PostgreSQL @db.Date 字段 */
export function parseIsoDateUtc(iso: string): Date {
  const m = ISO_DATE_RE.exec(iso);
  if (!m) throw new Error(`日期格式非法: ${iso}（应为 YYYY-MM-DD）`);
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) {
    throw new Error(`不存在的日期: ${iso}`);
  }
  return dt;
}

/** Date（PostgreSQL @db.Date 返回 UTC 午夜）→ "YYYY-MM-DD" */
export function formatIsoDateUtc(dt: Date): string {
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function addIsoDays(iso: string, delta: number): string {
  const dt = parseIsoDateUtc(iso);
  dt.setUTCDate(dt.getUTCDate() + delta);
  return formatIsoDateUtc(dt);
}

export function diffIsoDays(startIso: string, endIso: string): number {
  const ms = parseIsoDateUtc(endIso).getTime() - parseIsoDateUtc(startIso).getTime();
  return Math.round(ms / 86_400_000);
}
