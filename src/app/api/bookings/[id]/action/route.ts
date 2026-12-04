import { NextResponse, after } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { fail, handle, parseBody } from "@/lib/http";
import { getSessionUser } from "@/lib/session";
import { merchantAccess } from "@/lib/merchant";
import { transition } from "@/lib/booking/service";
import { processDueJobs } from "@/lib/jobs";

const body = z.object({
  action: z.enum(["confirm", "reject", "complete", "no_show", "cancel"]),
  t: z.string().optional(),
  reason: z.string().max(50).optional(),
});

/** 预约状态操作（确定性接口）：用户取消；店家确认/拒绝/完成/未到店 */
export const POST = handle(async (req: Request, ctx: RouteContext<"/api/bookings/[id]/action">) => {
  const { id } = await ctx.params;
  const input = await parseBody(req, body);
  const booking = await db.booking.findUnique({ where: { id } });
  if (!booking) throw fail(404, "not_found", "预约不存在");

  let view;
  if (input.action === "cancel") {
    const user = await getSessionUser();
    if (user?.id !== booking.userId) throw fail(403, "forbidden", "只能取消自己的预约");
    view = await transition(id, "cancel", "user");
  } else {
    const access = await merchantAccess(id, input.t);
    if (!access.ok) throw fail(403, "forbidden", "请使用店主微信打开商家链接");
    view = await transition(id, input.action, "merchant", { reason: input.reason });
  }
  after(() => processDueJobs());
  return NextResponse.json({ booking: view });
});
