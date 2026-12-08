import { NextResponse } from "next/server";
import { db } from "@/core/db";
import { env } from "@/core/env";
import { handle } from "@/core/http";
import { imageUrl } from "@/core/images";
import { findOwnedShops } from "@/scenes/haircut/domain/merchant";
import { getOrCreateUser } from "@/core/session";
import { getShop, toShopInfo } from "@/scenes/haircut/domain/shop";
import { maskPhone } from "@/core/phone";
import { bookingInclude, toBookingView } from "@/scenes/haircut/domain/view";
import { findStyles } from "@/scenes/haircut/tools";

type Banner = { kind: "style" | "shop"; image: string; styleId?: string; title?: string };

/** 页面启动数据：当前用户（无会话则创建匿名用户）、店铺信息、精选发型、进行中的预约 */
export const GET = handle(async () => {
  const user = await getOrCreateUser();
  const shop = await getShop();
  const [active, featured, ownedShops] = await Promise.all([
    db.booking.findFirst({
      where: { userId: user.id, status: { in: ["PENDING", "CONFIRMED"] }, endAt: { gt: new Date() } },
      include: bookingInclude,
      orderBy: { startAt: "asc" },
    }),
    findStyles(shop.id, { take: 6 }),
    findOwnedShops(user),
  ]);
  const e = env();
  return NextResponse.json({
    user: { id: user.id, hasPhone: !!user.phone, phoneMasked: maskPhone(user.phone), wechat: !!user.openid },
    shop: {
      ...toShopInfo(shop),
      intro: shop.intro,
      banners: (shop.banners as Banner[]).map((b) => ({ ...b, img: imageUrl(b.image, 750, b.title) })),
    },
    featuredStyles: featured.items,
    totalStyles: featured.total,
    isOwner: ownedShops.length > 0,
    active: active ? toBookingView(active) : null,
    demo: e.demo,
    smsMock: e.SMS_MODE === "mock",
  });
});
