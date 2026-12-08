import { NextResponse } from "next/server";
import { db } from "@/core/db";
import { fail, handle } from "@/core/http";
import { merchantAccess } from "@/scenes/haircut/domain/merchant";
import { shDate, todaySh } from "@/core/time";
import { bookingInclude, toBookingView } from "@/scenes/haircut/domain/view";

/** 店主工作台列表：待确认 + 今天起的已确认预约（仅已绑定店主可见） */
export const GET = handle(async () => {
  const access = await merchantAccess(null, null);
  if (!access.owner || !access.ownedShopIds.length) throw fail(403, "forbidden", "请先用绑定链接绑定店主身份");
  const list = await db.booking.findMany({
    where: { shopId: { in: access.ownedShopIds }, status: { in: ["PENDING", "CONFIRMED"] }, endAt: { gt: shDate(todaySh()) } },
    include: { ...bookingInclude, user: true },
    orderBy: { startAt: "asc" },
    take: 50,
  });
  const views = list.map((b) => toBookingView(b, { forMerchant: true }));
  return NextResponse.json({ pending: views.filter((v) => v.status === "PENDING"), confirmed: views.filter((v) => v.status === "CONFIRMED") });
});
