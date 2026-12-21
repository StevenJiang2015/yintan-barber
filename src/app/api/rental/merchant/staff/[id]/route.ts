import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/core/db";
import { clientIp, fail, handle, parseBody } from "@/core/http";
import { assertProviderAccess } from "@/core/provider";
import { getSessionUser } from "@/core/session";
import { updateStaffSchema, updateViewingStaff } from "@/scenes/rental/domain/staff";

/** 编辑或启停用带看顾问（仅 OWNER；重新启用时强制校验套餐 staff 上限与 LAPSED） */
export const PATCH = handle(async (req: NextRequest, context: { params: Promise<{ id: string }> }) => {
  const user = await getSessionUser();
  if (!user) throw fail(401, "no_session", "请先刷新页面建立会话");

  const { id } = await context.params;
  const existing = await db.viewingStaff.findUnique({ where: { id }, select: { id: true, providerId: true } });
  if (!existing) throw fail(404, "not_found", "顾问不存在");

  const ip = clientIp(req);
  await assertProviderAccess({
    providerId: existing.providerId,
    userId: user.id,
    roles: ["OWNER"],
    targetType: "ViewingStaff",
    targetId: existing.id,
    action: "staff.update",
    ip,
  });

  const patch = await parseBody(req, updateStaffSchema);
  const updated = await updateViewingStaff({
    staffId: existing.id,
    providerId: existing.providerId,
    patch,
    actorId: user.id,
    ip,
  });
  return NextResponse.json({ staff: updated });
});
