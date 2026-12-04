import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { db } from "@/core/db";
import { fail, handle, parseBody } from "@/core/http";
import { getSessionUser } from "@/core/session";
import { merchantAccess } from "@/scenes/haircut/domain/merchant";
import { appendEventForUser } from "@/core/conversation";
import { HAIRCUT_SCENE_ID, type HaircutMessageCard } from "@/scenes/haircut/cards";
import { bookingInclude, toBookingView } from "@/scenes/haircut/domain/view";
import { AREA_OPTIONS } from "@/scenes/haircut/workflow";

/** 预约详情：预约本人看到用户视图；店主（或演示模式下持签名链接者）看到商家视图 */
export const GET = handle(async (req: NextRequest, ctx: RouteContext<"/api/bookings/[id]">) => {
  const { id } = await ctx.params;
  const booking = await db.booking.findUnique({ where: { id }, include: { ...bookingInclude, user: true } });
  if (!booking) throw fail(404, "not_found", "预约不存在");
  const access = await merchantAccess(id, req.nextUrl.searchParams.get("t"));
  if (access.ok) return NextResponse.json({ role: "merchant", owner: access.owner, booking: toBookingView(booking, { forMerchant: true }) });
  const user = await getSessionUser();
  if (user?.id === booking.userId) return NextResponse.json({ role: "user", booking: toBookingView(booking) });
  throw fail(403, "forbidden", "无权查看该预约");
});

/** 预约成功后可选收集居住片区（一键选项） */
export const PATCH = handle(async (req: Request, ctx: RouteContext<"/api/bookings/[id]">) => {
  const { id } = await ctx.params;
  const { area } = await parseBody(req, z.object({ area: z.enum(AREA_OPTIONS as [string, ...string[]]) }));
  const user = await getSessionUser();
  const booking = await db.booking.findUnique({ where: { id } });
  if (!booking || booking.userId !== user?.id) throw fail(404, "not_found", "预约不存在");
  await db.booking.update({ where: { id }, data: { area } });
  await appendEventForUser<HaircutMessageCard>(user.id, HAIRCUT_SCENE_ID, [{ type: "notice", level: "info", text: "已记录，谢谢～" }]);
  return NextResponse.json({ ok: true });
});
