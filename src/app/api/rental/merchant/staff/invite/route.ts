import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { db } from "@/core/db";
import { env } from "@/core/env";
import { clientIp, fail, handle, parseBody } from "@/core/http";
import { assertProviderAccess, writeAuditLog } from "@/core/provider";
import { checkRateLimit } from "@/core/quota";
import { getSessionUser } from "@/core/session";
import { signRentalBind } from "@/scenes/rental/domain/tokens";

const schema = z.object({
  providerId: z.string().min(1),
  staffId: z.string().min(1).max(64).optional(),
});

/** OWNER 一键生成员工扫码/点击绑定链接（STAFF 角色，7 天有效，可选绑定至具体 ViewingStaff 顾问） */
export const POST = handle(async (req: NextRequest) => {
  const user = await getSessionUser();
  if (!user) throw fail(401, "no_session", "请先刷新页面建立会话");

  const { providerId, staffId } = await parseBody(req, schema);
  const ip = clientIp(req);

  await assertProviderAccess({
    providerId,
    userId: user.id,
    roles: ["OWNER"],
    targetType: "Provider",
    targetId: providerId,
    action: "staff.invite_link",
    ip,
  });

  let staffName: string | undefined;
  if (staffId) {
    const staff = await db.viewingStaff.findFirst({
      where: { id: staffId, providerId },
      select: { id: true, name: true },
    });
    if (!staff) throw fail(404, "not_found", "指定顾问不存在");
    staffName = staff.name;
  }

  await checkRateLimit(`staff-invite:${providerId}`, 20, 3600_000);
  const token = await signRentalBind(providerId, "STAFF", "7d", staffId);
  const path = `/rental?mb=${encodeURIComponent(token)}`;
  const url = `${env().baseUrl}${path}`;

  await writeAuditLog({
    providerId,
    actorId: user.id,
    actorRole: "merchant",
    action: "staff.invite_link",
    targetType: staffId ? "ViewingStaff" : "Provider",
    targetId: staffId ?? providerId,
    result: "allow",
    ...(staffName ? { diff: { staffName } } : {}),
    ip,
  });

  return NextResponse.json({ url, path, role: "STAFF", staffId, staffName, expiresInDays: 7 });
});
