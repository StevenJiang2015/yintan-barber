import { db } from "../db";
import { env } from "../env";
import { deliver } from "../adapters/notifier";
import { signToken } from "../tokens";
import { fmtDateTime } from "../time";
import { maskPhone } from "./view";

export type NotifyEvent =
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

export async function merchantLink(bookingId: string) {
  const t = await signToken({ p: "merchant", bid: bookingId }, "7d");
  return `${env().baseUrl}/?m=${bookingId}&t=${encodeURIComponent(t)}`;
}

/** 按事件组装通知内容并投递。内容与通道解耦：迁移正式服务号时只需改 wechat 适配器的模板映射。 */
export async function notifyBooking(event: NotifyEvent, bookingId: string) {
  const b = await db.booking.findUniqueOrThrow({ where: { id: bookingId }, include: { user: true, shop: true, service: true, style: true } });
  const base = env().baseUrl;
  const when = fmtDateTime(b.startAt);
  const what = `${b.style?.title ?? b.service.name} · ${b.people}人`;
  const userUrl = `${base}/?b=${b.id}`;
  const user = { openid: b.user.openid, phone: b.user.phone };
  const merchant = { openid: b.shop.ownerOpenid, phone: b.shop.ownerPhone, wecomWebhook: b.shop.wecomWebhook };

  switch (event) {
    case "merchant_new":
      return deliver(event, merchant, { title: "💈 新预约待确认", detail: `${when}｜${what}｜客户 ${maskPhone(b.user.phone) ?? "未绑定"}`, remark: "点击一键确认", url: await merchantLink(b.id) }, { allChannels: true });
    case "merchant_reminder":
      return deliver(event, merchant, { title: "⏳ 预约仍待确认", detail: `${when}｜${what}`, remark: "超时将自动取消", url: await merchantLink(b.id) }, { allChannels: true });
    case "merchant_cancelled":
      return deliver(event, merchant, { title: "客户已取消预约", detail: `${when}｜${what}`, url: await merchantLink(b.id) }, { allChannels: true });
    case "user_submitted":
      return deliver(event, user, { title: "预约已提交", detail: `${when}｜${what}`, remark: "店家确认后会再通知你", url: userUrl });
    case "user_confirmed":
      return deliver(event, user, { title: "✅ 预约成功", detail: `${when}｜${what}｜${b.shop.address}`, remark: "到店前会提醒你", url: userUrl });
    case "user_rejected":
      return deliver(event, user, { title: "预约未成功", detail: `${when}｜${b.rejectReason ?? "店家该时段无法接待"}`, remark: "点击换个时间", url: userUrl });
    case "user_expired":
      return deliver(event, user, { title: "预约已自动取消", detail: `${when}｜店家暂未确认`, remark: "点击换个时间", url: userUrl });
    case "user_remind_1d":
    case "user_remind_2h":
      return deliver(event, user, { title: "⏰ 到店提醒", detail: `${when}｜${what}｜${b.shop.address}`, remark: `如需取消请致电 ${b.shop.phone}`, url: userUrl });
    case "user_review":
      return deliver(event, user, { title: "服务已完成，邀请你评价", detail: `${b.shop.name}｜${what}`, remark: "点星星就行，10 秒搞定", url: `${base}/?r=${b.id}` });
  }
}
