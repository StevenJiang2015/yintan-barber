"use client";

import { toRegistry, type CardRendererMap } from "@/components/cards/types";
import type { RentalCard } from "../cards";
import { AdvisorContactCard, PurchaseCostQuoteCard } from "./AdvisorCards";
import { RentalConfirmCard, RentalOrderStatusCard } from "./OrderCards";
import { StayCalendarQuoteCard, ViewingSlotPickerCard } from "./PickerCards";
import { PropertyComparisonCard, PropertyDetailCard } from "./PropertyCards";

/** 房产看房与按天租房场景渲染器（缺少任何一种卡片类型都会在编译期报错） */
const renderers: CardRendererMap<RentalCard> = {
  property_comparison: PropertyComparisonCard,
  property_detail: PropertyDetailCard,
  viewing_slot_picker: ViewingSlotPickerCard,
  stay_calendar_quote: StayCalendarQuoteCard,
  rental_confirm: RentalConfirmCard,
  rental_order_status: RentalOrderStatusCard,
  purchase_cost_quote: PurchaseCostQuoteCard,
  advisor_contact: AdvisorContactCard,
};

export const rentalCardRenderers = toRegistry(renderers);
