import type { BookingView } from "../cards";
import { fmtDateTime, fmtPrice } from "../time";
import type { Booking, Review, Service, Style, User } from "@/generated/prisma/client";

export const STATUS_TEXT: Record<BookingView["status"], string> = {
  PENDING: "待店家确认",
  CONFIRMED: "已确认",
  REJECTED: "店家已婉拒",
  EXPIRED: "超时未确认",
  CANCELLED: "已取消",
  COMPLETED: "已完成",
  NO_SHOW: "未到店",
};

/** 已确认的预约，开始前 2 小时内不能在线取消（需电话联系店家） */
export const CANCEL_CUTOFF_MIN = 120;

export type BookingWithRefs = Booking & { service: Service; style: Style | null; review: Review | null; user?: User };

export function maskPhone(phone?: string | null) {
  return phone ? `${phone.slice(0, 3)}****${phone.slice(-4)}` : undefined;
}

export function toBookingView(b: BookingWithRefs, opts: { forMerchant?: boolean } = {}): BookingView {
  const minutesToStart = (b.startAt.getTime() - Date.now()) / 60000;
  const canCancel = b.status === "PENDING" || (b.status === "CONFIRMED" && minutesToStart > CANCEL_CUTOFF_MIN);
  return {
    id: b.id,
    bookingNo: b.bookingNo,
    status: b.status,
    statusText: STATUS_TEXT[b.status],
    startText: fmtDateTime(b.startAt),
    startAt: b.startAt.toISOString(),
    people: b.people,
    serviceName: b.service.name,
    styleTitle: b.style?.title,
    priceText: fmtPrice(b.priceCents),
    remark: b.remark ?? undefined,
    area: b.area ?? undefined,
    reviewed: !!b.review,
    canCancel,
    customerPhone: opts.forMerchant ? (b.user?.phone ?? undefined) : undefined,
  };
}

export const bookingInclude = { service: true, style: true, review: true } as const;
