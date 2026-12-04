import { appendEventForUser } from "@/core/conversation";
import { db } from "@/core/db";
import type { JobHandler } from "@/core/jobs";
import { fmtDateTime } from "@/core/time";
import { HAIRCUT_SCENE_ID, type HaircutMessageCard } from "../cards";
import { transition } from "./booking";
import type { HaircutJob } from "./jobs";
import { notifyBooking, type NotifyEvent } from "./notify";

// 所有处理器都先重新读取预约状态，保证重复执行或过期任务不会产生错误结果（幂等）。
export const haircutJobHandlers: Record<HaircutJob, JobHandler> = {
  async notify(p) {
    await notifyBooking(p.event as NotifyEvent, p.bookingId as string);
  },
  async merchant_reminder(p) {
    const b = await db.booking.findUnique({ where: { id: p.bookingId as string } });
    if (b?.status === "PENDING") await notifyBooking("merchant_reminder", b.id);
  },
  async expire_booking(p) {
    const b = await db.booking.findUnique({ where: { id: p.bookingId as string } });
    if (b?.status === "PENDING") await transition(b.id, "expire", "system");
  },
  async remind_user(p) {
    const b = await db.booking.findUnique({ where: { id: p.bookingId as string } });
    if (b?.status !== "CONFIRMED") return;
    const kind = p.kind === "1d" ? "1d" : "2h";
    await notifyBooking(kind === "1d" ? "user_remind_1d" : "user_remind_2h", b.id);
    await appendEventForUser<HaircutMessageCard>(b.userId, HAIRCUT_SCENE_ID, [
      { type: "notice", level: "info", refId: b.id, text: `⏰ 到店提醒：${fmtDateTime(b.startAt)}，记得准时到店哦` },
    ]);
  },
  async auto_complete(p) {
    const b = await db.booking.findUnique({ where: { id: p.bookingId as string } });
    if (b?.status === "CONFIRMED") await transition(b.id, "complete", "system");
  },
};
