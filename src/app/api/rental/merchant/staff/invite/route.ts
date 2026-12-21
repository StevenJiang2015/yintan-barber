import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { env } from "@/core/env";
import { clientIp, fail, handle, parseBody } from "@/core/http";
import { assertProviderAccess, writeAuditLog } from "@/core/provider";
import { checkRateLimit } from "@/core/quota";
import { getSessionUser } from "@/core/session";
import { signRentalBind } from "@/scenes/rental/domain/tokens";

const schema = z.object({
  providerId: z.string().min(1),
});

/** OWNER 一键生成员工扫码/点击绑定链接（STAFF 角色，7 天有效，免命令行） */
export const POST = handle(async (req: NextRequest) => {
  const user = await getSessionUser();
  if (!user) throw fail(401, "no_session", "请先刷新页面建立会话");

  const { providerId } = await parseBody(req, schema);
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

  await checkRateLimit(`staff-invite:${providerId}`, 20, 3600_000);
  const token = await signRentalBind(providerId, "STAFF");
  const path = `/rental?mb=${encodeURIComponent(token)}`;
  const url = `${env().baseUrl}${path}`;

  await writeAuditLog({
    providerId,
    actorId: user.id,
    actorRole: "merchant",
    action: "staff.invite_link",
    targetType: "Provider",
    targetId: providerId,
    result: "allow",
    ip,
  });

  return NextResponse.json({ url, path, role: "STAFF", expiresInDays: 7 });
});
