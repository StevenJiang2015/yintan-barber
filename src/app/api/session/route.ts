import { NextResponse } from "next/server";
import { env } from "@/core/env";
import { handle } from "@/core/http";
import { maskPhone } from "@/core/phone";
import { getOrCreateUser } from "@/core/session";
import { buildHaircutBootstrapData } from "@/scenes/haircut";

/** 兼容入口：保留原有理发扁平响应格式，供 MerchantPanel 与 smoke.mjs 平滑兼容；新场景请使用 /api/scenes/[scene]/bootstrap */
export const GET = handle(async () => {
  const user = await getOrCreateUser();
  const data = await buildHaircutBootstrapData(user);
  const e = env();
  return NextResponse.json({
    user: { id: user.id, hasPhone: !!user.phone, phoneMasked: maskPhone(user.phone), wechat: !!user.openid },
    ...data,
    demo: e.demo,
    smsMock: e.SMS_MODE === "mock",
  });
});
