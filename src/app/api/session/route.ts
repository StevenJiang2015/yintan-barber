import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { handle } from "@/lib/http";
import { imageUrl } from "@/lib/images";
import { isShopOwner } from "@/lib/merchant";
import { getOrCreateUser } from "@/lib/session";
import { getShop, toShopInfo } from "@/lib/shop";
import { bookingInclude, maskPhone, toBookingView } from "@/lib/booking/view";

type Banner = { kind: "style" | "shop"; image: string; styleId?: string; title?: string };

/** 页面启动数据：当前用户（无会话则创建匿名用户）、店铺信息、进行中的预约 */
export const GET = handle(async () => {
  const user = await getOrCreateUser();
  const shop = await getShop();
  const active = await db.booking.findFirst({
    where: { userId: user.id, status: { in: ["PENDING", "CONFIRMED"] }, endAt: { gt: new Date() } },
    include: bookingInclude,
    orderBy: { startAt: "asc" },
  });
  const e = env();
  return NextResponse.json({
    user: { id: user.id, hasPhone: !!user.phone, phoneMasked: maskPhone(user.phone), wechat: !!user.openid },
    shop: {
      ...toShopInfo(shop),
      intro: shop.intro,
      banners: (shop.banners as Banner[]).map((b) => ({ ...b, img: imageUrl(b.image, 750, b.title) })),
    },
    isOwner: isShopOwner(shop, user),
    active: active ? toBookingView(active) : null,
    demo: e.demo,
    smsMock: e.SMS_MODE === "mock",
  });
});
