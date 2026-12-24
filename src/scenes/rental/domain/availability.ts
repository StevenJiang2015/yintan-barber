import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/core/db";
import { fail } from "@/core/http";
import { todaySh } from "@/core/time";
import type { RentalBlockView, RentalUnitOption, StayCalendarDay } from "../cards";
import { addIsoDays, diffIsoDays, formatIsoDateUtc, parseIsoDateUtc, type RentConfig } from "./config";
import { resolveDailyRate } from "./pricing";

type Db = typeof db | Prisma.TransactionClient;

export const ACTIVE_STAY_STATUSES = ["PENDING", "CONFIRMED", "CHECKED_IN"] as const;

/** 判断两个左闭右开日期区间 [aStart, aEnd) 与 [bStart, bEnd) 是否重叠 */
export function dateRangesOverlap(aStart: string, aEnd: string, bStart: string, bEnd: string): boolean {
  return aStart < bEnd && bStart < aEnd;
}

/**
 * 在事务内为指定房源查找首个在 [checkIn, checkOut) 全程空闲的物理套间。
 * 当 lockUnits=true（下单或锁档写路径）时，先对房源全部活跃 RentalUnit 执行 FOR UPDATE 行锁串行化，
 * 100% 杜绝 STAY 订房与商户线下 RentalBlock 并发竞态。
 */
export async function findAvailableUnit(
  tx: Db,
  propertyId: string,
  checkIn: string,
  checkOut: string,
  lockUnits = false,
): Promise<{ id: string; unitLabel: string } | null> {
  const startDt = parseIsoDateUtc(checkIn);
  const endDt = parseIsoDateUtc(checkOut);

  let units: { id: string; unitLabel: string }[];
  if (lockUnits) {
    units = await tx.$queryRaw<{ id: string; unitLabel: string }[]>`
      SELECT "id", "unitLabel"
      FROM "RentalUnit"
      WHERE "propertyId" = ${propertyId} AND "active" = true
      ORDER BY "id" ASC
      FOR UPDATE
    `;
  } else {
    units = await tx.rentalUnit.findMany({
      where: { propertyId, active: true },
      orderBy: { id: "asc" },
      select: { id: true, unitLabel: true },
    });
  }
  if (!units.length) return null;

  const unitIds = units.map((u) => u.id);
  // 事务内同一 Prisma tx 复用单条 pg.Client 连接，串行查询可消除 pg concurrent query 警告
  const busyOrders = await tx.propertyOrder.findMany({
    where: {
      kind: "STAY",
      unitId: { in: unitIds },
      status: { in: [...ACTIVE_STAY_STATUSES] },
      checkIn: { lt: endDt },
      checkOut: { gt: startDt },
    },
    select: { unitId: true },
  });
  const busyBlocks = await tx.rentalBlock.findMany({
    where: {
      unitId: { in: unitIds },
      startDate: { lt: endDt },
      endDate: { gt: startDt },
    },
    select: { unitId: true },
  });

  const occupiedUnitIds = new Set<string>();
  for (const o of busyOrders) if (o.unitId) occupiedUnitIds.add(o.unitId);
  for (const b of busyBlocks) occupiedUnitIds.add(b.unitId);

  return units.find((u) => !occupiedUnitIds.has(u.id)) ?? null;
}

/** 批量筛选一批房源中在 [checkIn, checkOut) 至少有 1 套空闲物理套间的 propertyId 集合 */
export async function filterAvailablePropertyIds(
  propertyIds: readonly string[],
  checkIn: string,
  checkOut: string,
): Promise<Set<string>> {
  if (!propertyIds.length) return new Set();
  const startDt = parseIsoDateUtc(checkIn);
  const endDt = parseIsoDateUtc(checkOut);

  const units = await db.rentalUnit.findMany({
    where: { propertyId: { in: [...propertyIds] }, active: true },
    select: { id: true, propertyId: true },
  });
  if (!units.length) return new Set();

  const unitIds = units.map((u) => u.id);
  const [busyOrders, busyBlocks] = await Promise.all([
    db.propertyOrder.findMany({
      where: {
        kind: "STAY",
        unitId: { in: unitIds },
        status: { in: [...ACTIVE_STAY_STATUSES] },
        checkIn: { lt: endDt },
        checkOut: { gt: startDt },
      },
      select: { unitId: true },
    }),
    db.rentalBlock.findMany({
      where: {
        unitId: { in: unitIds },
        startDate: { lt: endDt },
        endDate: { gt: startDt },
      },
      select: { unitId: true },
    }),
  ]);

  const occupied = new Set<string>();
  for (const o of busyOrders) if (o.unitId) occupied.add(o.unitId);
  for (const b of busyBlocks) occupied.add(b.unitId);

  const freeProps = new Set<string>();
  for (const u of units) {
    if (!occupied.has(u.id)) freeProps.add(u.propertyId);
  }
  return freeProps;
}

/** 获取房源未来 days 天（默认 45 天）的真实空房月历（合并 STAY 订单与 RentalBlock） */
export async function getPropertyStayCalendar(
  propertyId: string,
  rentConfig: RentConfig,
  startDate: string,
  days = 45,
): Promise<{ calendar: StayCalendarDay[]; totalUnits: number }> {
  const endDate = addIsoDays(startDate, days);
  const startDt = parseIsoDateUtc(startDate);
  const endDt = parseIsoDateUtc(endDate);

  const units = await db.rentalUnit.findMany({
    where: { propertyId, active: true },
    select: { id: true },
  });
  const totalUnits = units.length;
  const unitIds = units.map((u) => u.id);

  const [orders, blocks] = unitIds.length
    ? await Promise.all([
        db.propertyOrder.findMany({
          where: {
            kind: "STAY",
            unitId: { in: unitIds },
            status: { in: [...ACTIVE_STAY_STATUSES] },
            checkIn: { lt: endDt },
            checkOut: { gt: startDt },
          },
          select: { unitId: true, checkIn: true, checkOut: true },
        }),
        db.rentalBlock.findMany({
          where: {
            unitId: { in: unitIds },
            startDate: { lt: endDt },
            endDate: { gt: startDt },
          },
          select: { unitId: true, startDate: true, endDate: true },
        }),
      ])
    : [[], []];

  const spans = [
    ...orders
      .filter((o) => o.unitId && o.checkIn && o.checkOut)
      .map((o) => ({ unitId: o.unitId!, start: formatIsoDateUtc(o.checkIn!), end: formatIsoDateUtc(o.checkOut!) })),
    ...blocks.map((b) => ({
      unitId: b.unitId,
      start: formatIsoDateUtc(b.startDate),
      end: formatIsoDateUtc(b.endDate),
    })),
  ];

  const calendar: StayCalendarDay[] = [];
  for (let i = 0; i < days; i++) {
    const iso = addIsoDays(startDate, i);
    const nextIso = addIsoDays(iso, 1);
    const busySet = new Set<string>();
    for (const s of spans) {
      if (dateRangesOverlap(iso, nextIso, s.start, s.end)) busySet.add(s.unitId);
    }
    const { dailyCents } = resolveDailyRate(rentConfig, iso);
    calendar.push({
      date: iso,
      dayNum: Number(iso.slice(8, 10)),
      shortDate: iso.slice(5).replace("-", "/"),
      availableUnits: Math.max(0, totalUnits - busySet.size),
      dailyCents,
    });
  }

  return { calendar, totalUnits };
}

/** 商户线下锁档（含 FOR UPDATE 行锁与已有 STAY 订单冲突检查，供测试与 Phase 2 工作台共用） */
export async function createRentalBlock(params: {
  providerId: string;
  unitId: string;
  startDate: string;
  endDate: string;
  reason?: string;
  createdByMemberId?: string;
}) {
  if (diffIsoDays(params.startDate, params.endDate) <= 0) {
    throw fail(400, "bad_dates", "结束日期必须晚于开始日期");
  }
  const startDt = parseIsoDateUtc(params.startDate);
  const endDt = parseIsoDateUtc(params.endDate);

  return db.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<{ id: string; propertyId: string }[]>`
      SELECT u."id", u."propertyId"
      FROM "RentalUnit" u
      JOIN "Property" p ON p."id" = u."propertyId"
      WHERE u."id" = ${params.unitId} AND p."providerId" = ${params.providerId}
      FOR UPDATE OF u
    `;
    if (!locked.length) throw fail(404, "not_found", "未找到该物理套间");

    const conflictOrder = await tx.propertyOrder.findFirst({
      where: {
        kind: "STAY",
        unitId: params.unitId,
        status: { in: [...ACTIVE_STAY_STATUSES] },
        checkIn: { lt: endDt },
        checkOut: { gt: startDt },
      },
      select: { orderNo: true },
    });
    if (conflictOrder) {
      throw fail(409, "stay_conflict", `该日期段已有进行中租房单（${conflictOrder.orderNo}），无法锁档`);
    }

    const conflictBlock = await tx.rentalBlock.findFirst({
      where: {
        unitId: params.unitId,
        startDate: { lt: endDt },
        endDate: { gt: startDt },
      },
      select: { startDate: true, endDate: true },
    });
    if (conflictBlock) {
      throw fail(
        409,
        "block_conflict",
        `该日期段与已有锁档（${formatIsoDateUtc(conflictBlock.startDate)} 至 ${formatIsoDateUtc(conflictBlock.endDate)}）重叠`,
      );
    }

    return tx.rentalBlock.create({
      data: {
        providerId: params.providerId,
        unitId: params.unitId,
        startDate: startDt,
        endDate: endDt,
        reason: params.reason?.trim() || "线下占档",
        ...(params.createdByMemberId ? { createdByMemberId: params.createdByMemberId } : {}),
      },
    });
  });
}

/** 列出指定商户可租物理套间（全店可选）与当前/未来线下锁档（可选按 createdByMemberId 隔离） */
export async function listRentalBlocks(
  providerId: string,
  opts: { createdByMemberId?: string } = {},
): Promise<{
  units: RentalUnitOption[];
  blocks: RentalBlockView[];
}> {
  const todayDt = parseIsoDateUtc(todaySh());
  const [unitRows, blockRows] = await Promise.all([
    db.rentalUnit.findMany({
      where: { active: true, property: { providerId, rentEnabled: true, active: true } },
      include: {
        property: {
          select: { id: true, title: true, sort: true, community: { select: { name: true } } },
        },
      },
      orderBy: [{ property: { sort: "asc" } }, { id: "asc" }],
    }),
    db.rentalBlock.findMany({
      where: {
        providerId,
        endDate: { gte: todayDt },
        ...(opts.createdByMemberId ? { createdByMemberId: opts.createdByMemberId } : {}),
      },
      include: {
        unit: {
          select: {
            id: true,
            unitLabel: true,
            property: {
              select: { id: true, title: true, community: { select: { name: true } } },
            },
          },
        },
      },
      orderBy: [{ startDate: "asc" }, { createdAt: "desc" }],
    }),
  ]);

  return {
    units: unitRows.map((u) => ({
      id: u.id,
      unitLabel: u.unitLabel,
      propertyId: u.property.id,
      propertyTitle: u.property.title,
      communityName: u.property.community.name,
    })),
    blocks: blockRows.map((b) => ({
      id: b.id,
      unitId: b.unit.id,
      unitLabel: b.unit.unitLabel,
      propertyId: b.unit.property.id,
      propertyTitle: b.unit.property.title,
      communityName: b.unit.property.community.name,
      startDate: formatIsoDateUtc(b.startDate),
      endDate: formatIsoDateUtc(b.endDate),
      reason: b.reason,
      createdAt: b.createdAt.toISOString(),
    })),
  };
}

/** 释放指定商户的一条线下锁档记录 */
export async function deleteRentalBlock(providerId: string, blockId: string) {
  const row = await db.rentalBlock.findFirst({
    where: { id: blockId, providerId },
    select: { id: true, unitId: true, startDate: true, endDate: true, reason: true },
  });
  if (!row) throw fail(404, "not_found", "未找到该锁档记录");
  await db.rentalBlock.delete({ where: { id: row.id } });
  return {
    id: row.id,
    unitId: row.unitId,
    startDate: formatIsoDateUtc(row.startDate),
    endDate: formatIsoDateUtc(row.endDate),
    reason: row.reason,
  };
}

/**
 * 纯函数：把日历里「当天无空房」的日期合并成连续区间，供大模型准确描述其他日期的空房情况。
 * 每个区间为 "YYYY-MM-DD" 或 "YYYY-MM-DD~YYYY-MM-DD"（含首尾，均为已满的入住日）。
 */
export function mergeFullDateRanges(calendar: readonly Pick<StayCalendarDay, "date" | "availableUnits">[]): string[] {
  const out: string[] = [];
  let start: string | null = null;
  let prev = "";
  const flush = () => {
    if (start === null) return;
    out.push(start === prev ? start : `${start}~${prev}`);
    start = null;
  };
  for (const d of calendar) {
    if (d.availableUnits > 0) {
      flush();
      continue;
    }
    if (start !== null && addIsoDays(prev, 1) !== d.date) flush();
    if (start === null) start = d.date;
    prev = d.date;
  }
  flush();
  return out;
}
