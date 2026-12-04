import type { Booking, BookingStatus, Prisma, Review, Service, Shop, Style, User } from "@/generated/prisma/client";
import type { TemplateMessage } from "@/core/adapters/wechat";
import type { Recipient } from "@/core/adapters/notifier";
import { appendEventForUser } from "@/core/conversation";
import { fail } from "@/core/http";
import { fmtDateTime } from "@/core/time";
import type { TransitionRule, WorkflowSpec } from "@/core/workflow";
import { HAIRCUT_SCENE_ID, type BookingView, type HaircutMessageCard } from "./cards";
import { cancelBookingJobs, enqueueJob as enqueue } from "./domain/jobs";

// ───────────────────────── 理发预约业务常量与状态规则 ─────────────────────────

export const AREA_OPTIONS = ["银滩旅游度假区", "海阳所", "乳山市区", "暂不透露"];
export const MAX_ACTIVE_BOOKINGS = 2;
/** 已确认的预约，开始前 2 小时内不能在线取消（需电话联系店家） */
export const CANCEL_CUTOFF_MIN = 120;
export const BOOKING_WINDOW_DAYS = 14;
export const LEAD_MINUTES = 30;

export const BOOKING_STATUS_TEXT: Record<BookingView["status"], string> = {
  PENDING: "待店家确认",
  CONFIRMED: "已确认",
  REJECTED: "店家已婉拒",
  EXPIRED: "超时未确认",
  CANCELLED: "已取消",
  COMPLETED: "已完成",
  NO_SHOW: "未到店",
};

export type BookingAction = "confirm" | "reject" | "cancel" | "complete" | "no_show" | "expire";
export const API_BOOKING_ACTIONS = ["confirm", "reject", "complete", "no_show", "cancel"] as const;

export const BOOKING_RULES: Record<BookingAction, TransitionRule<BookingStatus>> = {
  confirm: { from: ["PENDING"], to: "CONFIRMED", actors: ["merchant"] },
  reject: { from: ["PENDING"], to: "REJECTED", actors: ["merchant"] },
  expire: { from: ["PENDING"], to: "EXPIRED", actors: ["system"] },
  cancel: { from: ["PENDING", "CONFIRMED"], to: "CANCELLED", actors: ["user"] },
  complete: { from: ["CONFIRMED"], to: "COMPLETED", actors: ["merchant", "system"] },
  no_show: { from: ["CONFIRMED"], to: "NO_SHOW", actors: ["merchant"] },
};

export type BookingEntity = Booking & { service: Service; style: Style | null; review: Review | null; user?: User };

export function canUserCancel(b: Pick<Booking, "status" | "startAt">, now = Date.now()): boolean {
  const minutesToStart = (b.startAt.getTime() - now) / 60000;
  return b.status === "PENDING" || (b.status === "CONFIRMED" && minutesToStart > CANCEL_CUTOFF_MIN);
}

/** 理发预约状态机规约：规则表 + 前置守卫 + 事务内副作用 */
export const haircutWorkflow: WorkflowSpec<
  BookingStatus,
  BookingAction,
  BookingEntity,
  Prisma.TransactionClient,
  { reason?: string }
> = {
  rules: BOOKING_RULES,

  guard(booking, action) {
    if (action === "cancel" && !canUserCancel(booking)) {
      throw fail(409, "too_late", "距开始不足 2 小时，请致电店家取消");
    }
  },

  async effects(tx, action, b) {
    const when = fmtDateTime(b.startAt);
    const retry = ["换个时间", "看看明天"];
    const notice = (level: "info" | "success" | "warn", text: string, replies?: string[]) =>
      appendEventForUser<HaircutMessageCard>(b.userId, HAIRCUT_SCENE_ID, [{ type: "notice", level, text, refId: b.id, replies }], tx);

    switch (action) {
      case "confirm": {
        await enqueue(tx, "notify", { event: "user_confirmed", bookingId: b.id });
        const start = b.startAt.getTime();
        const now = Date.now();
        if (start - now > 24 * 3600000) await enqueue(tx, "remind_user", { bookingId: b.id, kind: "1d" }, new Date(start - 24 * 3600000));
        if (start - now > 2 * 3600000) await enqueue(tx, "remind_user", { bookingId: b.id, kind: "2h" }, new Date(start - 2 * 3600000));
        await enqueue(tx, "auto_complete", { bookingId: b.id }, new Date(b.endAt.getTime() + 2 * 3600000));
        await notice("success", `✅ 店家已确认：${when}，到店前会提醒你`);
        break;
      }
      case "reject":
        await enqueue(tx, "notify", { event: "user_rejected", bookingId: b.id });
        await notice("warn", `店家暂时无法接待 ${when}（${b.rejectReason}），换个时间试试？`, retry);
        break;
      case "expire":
        await enqueue(tx, "notify", { event: "user_expired", bookingId: b.id });
        await notice("warn", `店家暂未确认，${when} 的预约已自动取消，换个时间试试？`, retry);
        break;
      case "cancel":
        await cancelBookingJobs(tx, b.id, ["merchant_reminder", "expire_booking", "remind_user", "auto_complete"]);
        await enqueue(tx, "notify", { event: "merchant_cancelled", bookingId: b.id });
        await notice("info", `已取消 ${when} 的预约`);
        break;
      case "complete":
        await cancelBookingJobs(tx, b.id, ["remind_user", "auto_complete"]);
        await enqueue(tx, "notify", { event: "user_review", bookingId: b.id });
        await appendEventForUser<HaircutMessageCard>(
          b.userId,
          HAIRCUT_SCENE_ID,
          [
            { type: "notice", level: "success", text: "💈 服务已完成，感谢光临！", refId: b.id },
            { type: "review", bookingId: b.id, title: b.style?.title ?? "本次服务" },
          ],
          tx,
        );
        break;
      case "no_show":
        await cancelBookingJobs(tx, b.id, ["remind_user", "auto_complete"]);
        break;
    }
  },
};

// ───────────────────────── 理发场景通知文案映射 ─────────────────────────

export type HaircutNotifyEvent =
  | "merchant_new"
  | "merchant_reminder"
  | "merchant_cancelled"
  | "user_submitted"
  | "user_confirmed"
  | "user_rejected"
  | "user_expired"
  | "user_remind_1d"
  | "user_remind_2h"
  | "user_review";

type BookingForNotify = Booking & { user: User; shop: Shop; service: Service; style: Style | null };

export function buildHaircutNotification(
  event: HaircutNotifyEvent,
  b: BookingForNotify,
  urls: { baseUrl: string; merchantUrl: string },
  maskedCustomerPhone?: string,
): { to: Recipient; message: TemplateMessage; allChannels?: boolean } {
  const when = fmtDateTime(b.startAt);
  const what = `${b.style?.title ?? b.service.name} · ${b.people}人`;
  const userUrl = `${urls.baseUrl}/?b=${b.id}`;
  const user: Recipient = { openid: b.user.openid, phone: b.user.phone };
  const merchant: Recipient = { openid: b.shop.ownerOpenid, phone: b.shop.ownerPhone, wecomWebhook: b.shop.wecomWebhook };

  switch (event) {
    case "merchant_new":
      return {
        to: merchant,
        allChannels: true,
        message: {
          title: "💈 新预约待确认",
          detail: `${when}｜${what}｜客户 ${maskedCustomerPhone ?? "未绑定"}`,
          remark: "点击一键确认",
          url: urls.merchantUrl,
        },
      };
    case "merchant_reminder":
      return {
        to: merchant,
        allChannels: true,
        message: { title: "⏳ 预约仍待确认", detail: `${when}｜${what}`, remark: "超时将自动取消", url: urls.merchantUrl },
      };
    case "merchant_cancelled":
      return {
        to: merchant,
        allChannels: true,
        message: { title: "客户已取消预约", detail: `${when}｜${what}`, url: urls.merchantUrl },
      };
    case "user_submitted":
      return {
        to: user,
        message: { title: "预约已提交", detail: `${when}｜${what}`, remark: "店家确认后会再通知你", url: userUrl },
      };
    case "user_confirmed":
      return {
        to: user,
        message: { title: "✅ 预约成功", detail: `${when}｜${what}｜${b.shop.address}`, remark: "到店前会提醒你", url: userUrl },
      };
    case "user_rejected":
      return {
        to: user,
        message: { title: "预约未成功", detail: `${when}｜${b.rejectReason ?? "店家该时段无法接待"}`, remark: "点击换个时间", url: userUrl },
      };
    case "user_expired":
      return {
        to: user,
        message: { title: "预约已自动取消", detail: `${when}｜店家暂未确认`, remark: "点击换个时间", url: userUrl },
      };
    case "user_remind_1d":
    case "user_remind_2h":
      return {
        to: user,
        message: { title: "⏰ 到店提醒", detail: `${when}｜${what}｜${b.shop.address}`, remark: `如需取消请致电 ${b.shop.phone}`, url: userUrl },
      };
    case "user_review":
      return {
        to: user,
        message: {
          title: "服务已完成，邀请你评价",
          detail: `${b.shop.name}｜${what}`,
          remark: "点星星就行，10 秒搞定",
          url: `${urls.baseUrl}/?r=${b.id}`,
        },
      };
  }
}
