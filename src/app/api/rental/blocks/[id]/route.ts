import { NextResponse } from "next/server";
import { db } from "@/core/db";
import { clientIp, fail, handle } from "@/core/http";
import { assertProviderAccess, writeAuditLog } from "@/core/provider";
import { getSessionUser } from "@/core/session";
import { deleteRentalBlock } from "@/scenes/rental/domain/availability";

/** 商户释放一条线下占档记录（强校验 providerId 归属 + 审计日志） */
export const DELETE = handle(async (req: Request, context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  const user = await getSessionUser();
  if (!user) throw fail(401, "no_session", "请先刷新页面建立会话");

  const existing = await db.rentalBlock.findUnique({
    where: { id },
    select: { id: true, providerId: true, createdByMemberId: true },
  });
  if (!existing) throw fail(404, "not_found", "未找到该锁档记录");

  const ip = clientIp(req);
  const access = await assertProviderAccess({
    providerId: existing.providerId,
    userId: user.id,
    targetType: "RentalBlock",
    targetId: existing.id,
    action: "block.manual_release",
    ip,
  });
  if (access.role === "STAFF" && existing.createdByMemberId !== access.id) {
    throw fail(403, "forbidden", "仅可释放自己创建的锁档记录");
  }

  const deleted = await deleteRentalBlock(existing.providerId, existing.id);

  await writeAuditLog({
    providerId: existing.providerId,
    actorId: user.id,
    actorRole: "merchant",
    action: "block.manual_release",
    targetType: "RentalBlock",
    targetId: deleted.id,
    result: "allow",
    diff: {
      unitId: deleted.unitId,
      startDate: deleted.startDate,
      endDate: deleted.endDate,
      reason: deleted.reason,
    },
    ip,
  });

  return NextResponse.json({ ok: true, deleted });
});
