import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { fail, handle, parseBody } from "@/lib/http";
import { getOrCreateUser } from "@/lib/session";
import { verifyToken, type BindPayload } from "@/lib/tokens";

/** 店主绑定：用 `npm run merchant:link` 生成的一次性链接，在店主手机微信中打开即可绑定 */
export const POST = handle(async (req: Request) => {
  const { token } = await parseBody(req, z.object({ token: z.string() }));
  const payload = await verifyToken<BindPayload>(token, "bind");
  if (!payload) throw fail(400, "invalid", "绑定链接无效或已过期");
  const user = await getOrCreateUser();
  await db.shop.update({
    where: { id: payload.shopId },
    data: { ownerUserId: user.id, ownerOpenid: user.openid ?? undefined, ownerPhone: user.phone ?? undefined },
  });
  return NextResponse.json({ ok: true, wechat: !!user.openid });
});
