import { NextResponse, type NextRequest } from "next/server";
import { clientIp, fail, handle, parseBody } from "@/core/http";
import { loadEntitlement } from "@/core/plan";
import { assertProviderAccess } from "@/core/provider";
import { getSessionUser } from "@/core/session";
import { createStaffSchema, createViewingStaff, listViewingStaff } from "@/scenes/rental/domain/staff";

/** 查看当前商户带看顾问列表与套餐上限（OWNER / STAFF 均可查看） */
export const GET = handle(async (req: NextRequest) => {
  const user = await getSessionUser();
  if (!user) throw fail(401, "no_session", "请先刷新页面建立会话");

  const providerId = req.nextUrl.searchParams.get("providerId")?.trim();
  if (!providerId) throw fail(400, "bad_request", "缺少 providerId");

  const access = await assertProviderAccess({
    providerId,
    userId: user.id,
    targetType: "Provider",
    targetId: providerId,
    action: "staff.list",
    ip: clientIp(req),
  });

  const [staff, ent] = await Promise.all([listViewingStaff(providerId), loadEntitlement(providerId)]);
  return NextResponse.json({
    staff,
    role: access.role,
    canManage: access.role === "OWNER",
    limit: ent?.limits.staff ?? 2,
    planState: ent?.state ?? "ACTIVE",
  });
});

/** 新增带看顾问（仅 OWNER，事务内强校验套餐 staff 上限与 LAPSED） */
export const POST = handle(async (req: NextRequest) => {
  const user = await getSessionUser();
  if (!user) throw fail(401, "no_session", "请先刷新页面建立会话");

  const body = await parseBody(req, createStaffSchema);
  const ip = clientIp(req);

  await assertProviderAccess({
    providerId: body.providerId,
    userId: user.id,
    roles: ["OWNER"],
    targetType: "Provider",
    targetId: body.providerId,
    action: "staff.create",
    ip,
  });

  const created = await createViewingStaff({
    providerId: body.providerId,
    name: body.name,
    openHours: body.openHours,
    actorId: user.id,
    ip,
  });
  return NextResponse.json({ staff: created }, { status: 201 });
});
