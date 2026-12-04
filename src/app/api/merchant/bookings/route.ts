import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { fail, handle } from "@/lib/http";
import { merchantAccess } from "@/lib/merchant";
import { shDate, todaySh } from "@/lib/time";
import { bookingInclude, toBookingView } from "@/lib/booking/view";

/** 店主工作台列表：待确认 + 今天起的已确认预约（仅已绑定店主可见） */
export const GET = handle(async () => {
  const access = await merchantAccess(null, null);
  if (!access.owner) throw fail(403, "forbidden", "请先用绑定链接绑定店主身份");
  const list = await db.booking.findMany({
    where: { shopId: access.shop.id, status: { in: ["PENDING", "CONFIRMED"] }, endAt: { gt: shDate(todaySh()) } },
    include: { ...bookingInclude, user: true },
    orderBy: { startAt: "asc" },
    take: 50,
  });
  const views = list.map((b) => toBookingView(b, { forMerchant: true }));
  return NextResponse.json({ pending: views.filter((v) => v.status === "PENDING"), confirmed: views.filter((v) => v.status === "CONFIRMED") });
});
