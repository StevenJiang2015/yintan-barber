import { deliver } from "@/core/adapters/notifier";
import { db } from "@/core/db";
import { env } from "@/core/env";
import { maskPhone } from "@/core/phone";
import { buildHaircutNotification, type HaircutNotifyEvent } from "../workflow";
import { signMerchantLink } from "./tokens";

export type NotifyEvent = HaircutNotifyEvent;

export async function merchantLink(bookingId: string, shopId: string) {
  const t = await signMerchantLink(bookingId, shopId);
  return `${env().baseUrl}/?m=${bookingId}&t=${encodeURIComponent(t)}`;
}

/** 按场景通知映射生成文案并交由通知适配器投递 */
export async function notifyBooking(event: NotifyEvent, bookingId: string) {
  const b = await db.booking.findUniqueOrThrow({
    where: { id: bookingId },
    include: { user: true, shop: true, service: true, style: true },
  });
  const spec = buildHaircutNotification(
    event,
    b,
    { baseUrl: env().baseUrl, merchantUrl: await merchantLink(b.id, b.shopId) },
    maskPhone(b.user.phone),
  );
  return deliver(event, spec.to, spec.message, { allChannels: spec.allChannels });
}
