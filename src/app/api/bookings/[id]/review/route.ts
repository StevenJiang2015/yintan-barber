import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/core/db";
import { fail, handle, parseBody } from "@/core/http";
import { getSessionUser } from "@/core/session";
import { appendMessage, getConversation, saveSlots } from "@/core/conversation";
import { HAIRCUT_SCENE_ID, type HaircutSlots } from "@/scenes/haircut/cards";

/** 星级评价（按钮一键写库）；随后 AI 追问一句感受，下一条消息记为评价内容 */
export const POST = handle(async (req: Request, ctx: RouteContext<"/api/bookings/[id]/review">) => {
  const { id } = await ctx.params;
  const { rating } = await parseBody(req, z.object({ rating: z.number().int().min(1).max(5) }));
  const user = await getSessionUser();
  const booking = await db.booking.findUnique({ where: { id }, include: { review: true } });
  if (!booking || booking.userId !== user?.id) throw fail(404, "not_found", "预约不存在");
  if (booking.status !== "COMPLETED") throw fail(409, "bad_state", "服务完成后才能评价");
  if (booking.review) throw fail(409, "reviewed", "已经评价过啦");

  await db.review.create({ data: { bookingId: id, rating } });
  const conv = await getConversation(user.id, HAIRCUT_SCENE_ID);
  await saveSlots(conv.id, { ...((conv.slots ?? {}) as HaircutSlots), reviewBookingId: id });
  await appendMessage(conv.id, {
    role: "assistant",
    content: rating >= 4 ? `谢谢你的 ${rating} 星好评！方便说说这次哪里最满意吗？` : `谢谢你的 ${rating} 星反馈，哪里没做好？我们一定改进。`,
    suggestions: rating >= 4 ? ["手艺好", "服务热情", "环境干净", "跳过"] : ["等太久", "效果不满意", "跳过"],
  });
  return NextResponse.json({ ok: true });
});
