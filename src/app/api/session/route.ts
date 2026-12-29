import { NextResponse } from "next/server";
import { env } from "@/core/env";
import { clientIp, handle } from "@/core/http";
import { maskPhone } from "@/core/phone";
import { checkRateLimit } from "@/core/quota";
import { getOrCreateUser } from "@/core/session";
import { buildHaircutBootstrapData } from "@/scenes/haircut";

/** 兼容入口：保留原有理发扁平响应格式，供 MerchantPanel 与 smoke.mjs 平滑兼容；新场景请使用 /api/scenes/[scene]/bootstrap */
export const GET = handle(async (req: Request) => {
  await checkRateLimit(`session:ip:${clientIp(req)}`, 60, 60_000);
  const user = await getOrCreateUser();
  await checkRateLimit(`session:user:${user.id}`, 30, 60_000);
  const data = await buildHaircutBootstrapData(user);
  const e = env();
  return NextResponse.json({
    user: { id: user.id, hasPhone: !!user.phone, phoneMasked: maskPhone(user.phone), wechat: !!user.openid },
    ...data,
    demo: e.demo,
    smsMock: e.SMS_MODE === "mock",
  });
});
