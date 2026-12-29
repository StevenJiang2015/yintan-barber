import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/core/db";
import { fail } from "@/core/http";
import { assertCapacity, lockEntitlement } from "@/core/plan";
import { writeAuditLog } from "@/core/provider";

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** 每周 7 天（0=周日 .. 6=周六）带看营业时段；null 表示休息 */
export const staffOpenHoursSchema = z
  .array(
    z
      .tuple([z.string().regex(HHMM, "时间格式需为 HH:mm"), z.string().regex(HHMM, "时间格式需为 HH:mm")])
      .refine(([start, end]) => start < end, "结束时间需晚于开始时间")
      .nullable(),
  )
  .length(7, "openHours 需包含周日至周六共 7 天配置");

export type StaffOpenHours = z.infer<typeof staffOpenHoursSchema>;

export const DEFAULT_STAFF_OPEN_HOURS: StaffOpenHours = [
  ["09:00", "18:00"],
  ["09:00", "18:00"],
  ["09:00", "18:00"],
  ["09:00", "18:00"],
  ["09:00", "18:00"],
  ["09:00", "18:00"],
  ["09:00", "18:00"],
];

export const createStaffSchema = z.object({
  providerId: z.string().min(1),
  name: z.string().trim().min(1, "请填写顾问姓名").max(32, "姓名不超过 32 字"),
  openHours: staffOpenHoursSchema.optional(),
});

export const updateStaffSchema = z.object({
  name: z.string().trim().min(1, "请填写顾问姓名").max(32, "姓名不超过 32 字").optional(),
  openHours: staffOpenHoursSchema.optional(),
  active: z.boolean().optional(),
});

export type ViewingStaffView = {
  id: string;
  providerId: string;
  name: string;
  openHours: StaffOpenHours;
  active: boolean;
  memberId: string | null;
};

function normalizeOpenHours(raw: unknown): StaffOpenHours {
  const parsed = staffOpenHoursSchema.safeParse(raw);
  return parsed.success ? parsed.data : DEFAULT_STAFF_OPEN_HOURS;
}

export async function listViewingStaff(providerId: string): Promise<ViewingStaffView[]> {
  const rows = await db.viewingStaff.findMany({
    where: { providerId },
    orderBy: [{ active: "desc" }, { createdAt: "asc" }, { id: "asc" }],
    select: { id: true, providerId: true, name: true, openHours: true, active: true, memberId: true },
  });
  return rows.map((r) => ({
    id: r.id,
    providerId: r.providerId,
    name: r.name,
    openHours: normalizeOpenHours(r.openHours),
    active: r.active,
    memberId: r.memberId,
  }));
}

/** 创建带看顾问：事务内锁 Provider 行并强制校验套餐 staff 上限与 LAPSED 状态 */
export async function createViewingStaff(opts: {
  providerId: string;
  name: string;
  openHours?: StaffOpenHours;
  actorId: string;
  ip?: string | null;
}): Promise<ViewingStaffView> {
  const openHours = opts.openHours ?? DEFAULT_STAFF_OPEN_HOURS;
  const created = await db.$transaction(async (tx) => {
    const ent = await lockEntitlement(tx, opts.providerId);
    const activeCount = await tx.viewingStaff.count({ where: { providerId: opts.providerId, active: true } });
    assertCapacity(ent, "staff", activeCount, 1);
    return tx.viewingStaff.create({
      data: {
        providerId: opts.providerId,
        name: opts.name.trim(),
        openHours: openHours as unknown as Prisma.InputJsonValue,
        active: true,
      },
      select: { id: true, providerId: true, name: true, openHours: true, active: true, memberId: true },
    });
  });

  await writeAuditLog({
    providerId: opts.providerId,
    actorId: opts.actorId,
    actorRole: "merchant",
    action: "staff.create",
    targetType: "ViewingStaff",
    targetId: created.id,
    result: "allow",
    diff: { name: created.name },
    ip: opts.ip,
  });

  return {
    id: created.id,
    providerId: created.providerId,
    name: created.name,
    openHours: normalizeOpenHours(created.openHours),
    active: created.active,
    memberId: created.memberId,
  };
}

/** 更新带看顾问：重新启用（false -> true）同样加锁校验套餐 staff 上限与 LAPSED */
export async function updateViewingStaff(opts: {
  staffId: string;
  providerId: string;
  patch: z.infer<typeof updateStaffSchema>;
  actorId: string;
  ip?: string | null;
}): Promise<ViewingStaffView> {
  const updated = await db.$transaction(async (tx) => {
    const existing = await tx.viewingStaff.findUnique({
      where: { id: opts.staffId },
      select: { id: true, providerId: true, name: true, openHours: true, active: true },
    });
    if (!existing || existing.providerId !== opts.providerId) {
      throw fail(404, "not_found", "顾问不存在");
    }

    const turningOn = opts.patch.active === true && !existing.active;
    if (turningOn) {
      const ent = await lockEntitlement(tx, opts.providerId);
      const activeCount = await tx.viewingStaff.count({ where: { providerId: opts.providerId, active: true } });
      assertCapacity(ent, "staff", activeCount, 1);
    }

    return tx.viewingStaff.update({
      where: { id: existing.id },
      data: {
        ...(opts.patch.name !== undefined ? { name: opts.patch.name.trim() } : {}),
        ...(opts.patch.openHours !== undefined
          ? { openHours: opts.patch.openHours as unknown as Prisma.InputJsonValue }
          : {}),
        ...(opts.patch.active !== undefined ? { active: opts.patch.active } : {}),
      },
      select: { id: true, providerId: true, name: true, openHours: true, active: true, memberId: true },
    });
  });

  await writeAuditLog({
    providerId: opts.providerId,
    actorId: opts.actorId,
    actorRole: "merchant",
    action: "staff.update",
    targetType: "ViewingStaff",
    targetId: updated.id,
    result: "allow",
    diff: {
      ...(opts.patch.name !== undefined ? { name: opts.patch.name } : {}),
      ...(opts.patch.active !== undefined ? { active: opts.patch.active } : {}),
      ...(opts.patch.openHours !== undefined ? { openHoursUpdated: true } : {}),
    },
    ip: opts.ip,
  });

  return {
    id: updated.id,
    providerId: updated.providerId,
    name: updated.name,
    openHours: normalizeOpenHours(updated.openHours),
    active: updated.active,
    memberId: updated.memberId,
  };
}
