"use client";

import { toRegistry, type CardRendererMap } from "@/components/cards/types";
import type { HaircutCard } from "../cards";
import { AreaCard, BookingStatusCard, ConfirmCard, ReviewCard } from "./BookingCards";
import { ShopCard } from "./ShopCard";
import { SlotPickerCard } from "./SlotPickerCard";
import { PickedStyle, StylesCard } from "./StyleCards";

/** 理发场景卡片渲染器（缺少任何一种卡片类型都会编译报错） */
const renderers: CardRendererMap<HaircutCard> = {
  styles: StylesCard,
  picked_style: ({ card }) => <PickedStyle style={card.style} />,
  slot_picker: SlotPickerCard,
  shop: ShopCard,
  booking_confirm: ConfirmCard,
  booking_status: BookingStatusCard,
  area: AreaCard,
  review: ReviewCard,
};

export const haircutCardRenderers = toRegistry(renderers);
