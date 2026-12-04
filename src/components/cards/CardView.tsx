"use client";

import type { Card } from "@/lib/cards";
import { AreaCard, BookingStatusCard, ConfirmCard, ReviewCard } from "./BookingCards";
import { NoticeCard, ShopCard } from "./MiscCards";
import { PickedStyle, StylesCard } from "./StyleCards";
import type { CardHandlers } from "./types";

/** 按 type 分发卡片组件；未知类型降级为空（前后端版本不一致时不崩溃） */
export default function CardView({ card, h }: { card: Card; h: CardHandlers }) {
  switch (card.type) {
    case "styles":
      return <StylesCard card={card} h={h} />;
    case "picked_style":
      return <PickedStyle style={card.style} />;
    case "shop":
      return <ShopCard card={card} />;
    case "booking_confirm":
      return <ConfirmCard card={card} h={h} />;
    case "notice":
      return <NoticeCard card={card} h={h} />;
    case "booking_status":
      return <BookingStatusCard card={card} h={h} />;
    case "review":
      return <ReviewCard card={card} h={h} />;
    case "area":
      return <AreaCard card={card} h={h} />;
    default:
      return null;
  }
}
