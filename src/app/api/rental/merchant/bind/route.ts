import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/core/db";
import { fail, handle, parseBody } from "@/core/http";
import { writeAuditLog } from "@/core/provider";
import { getOrCreateUser } from "@/core/session";
import { RENTAL_SCENE_ID } from "@/scenes/rental/cards";
import { verifyRentalBind } from "@/scenes/rental/domain/tokens";

/** 房产商户零密码绑定：用 `npm run rental:merchant:link` 生成的 7 天令牌在微信中打开即可绑定 */
export const POST = handle(async (req: Request) => {
  const { token } = await parseBody(req, z.object({ token: z.string().min(1) }));
  const payload = await verifyRentalBind(token);
  if (!payload) throw fail(400, "invalid", "绑定链接无效或已过期");

  const provider = await db.provider.findFirst({
    where: { id: payload.providerId, sceneId: RENTAL_SCENE_ID, status: "ACTIVE" },
    select: { id: true, name: true },
  });
  if (!provider) throw fail(404, "not_found", "目标商户不存在或已停用");

  const user = await getOrCreateUser();
  const member = await db.providerMember.upsert({
    where: { providerId_userId: { providerId: provider.id, userId: user.id } },
    create: {
      providerId: provider.id,
      userId: user.id,
      role: payload.role,
      openid: user.openid ?? undefined,
      active: true,
    },
    update: {
      role: payload.role,
      openid: user.openid ?? undefined,
      active: true,
    },
  });

  await writeAuditLog({
    providerId: provider.id,
    actorId: user.id,
    actorRole: "merchant",
    action: "merchant.member_bound",
    targetType: "ProviderMember",
    targetId: member.id,
    result: "allow",
    diff: { role: payload.role, userId: user.id },
    ip: req.headers.get("x-forwarded-for")?.split(",")[0] ?? null,
  });

  return NextResponse.json({
    ok: true,
    provider,
    role: member.role,
    wechat: Boolean(user.openid),
  });
});
