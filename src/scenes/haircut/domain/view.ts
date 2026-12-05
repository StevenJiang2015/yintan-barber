import { fmtDateTime, fmtPrice } from "@/core/time";
import type { BookingView } from "../cards";
import {
  BOOKING_STATUS_TEXT,
  CANCEL_CUTOFF_MIN,
  canUserCancel,
  type BookingEntity,
} from "../workflow";

export const STATUS_TEXT = BOOKING_STATUS_TEXT;
export { CANCEL_CUTOFF_MIN };

export type BookingWithRefs = BookingEntity;

export function toBookingView(b: BookingWithRefs, opts: { forMerchant?: boolean } = {}): BookingView {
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
    durationMin: b.service.durationMin * b.people,
    remark: b.remark ?? undefined,
    area: b.area ?? undefined,
    reviewed: !!b.review,
    canCancel: canUserCancel(b),
    customerPhone: opts.forMerchant ? (b.user?.phone ?? undefined) : undefined,
  };
}

export const bookingInclude = { service: true, style: true, review: true } as const;
