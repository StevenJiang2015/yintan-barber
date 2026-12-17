// 前端使用的卡片与消息类型（客户端安全，不引入服务端模块）：核心通用卡片 + 已注册场景的卡片。
import type { ChatMessage as CoreChatMessage, CommonCard, StreamEvent as CoreStreamEvent } from "@/core/cards";
import type { HaircutAction, HaircutCard } from "./haircut/cards";
import type { RentalAction, RentalCard } from "./rental/cards";

export type { BookingView, ScheduleDay, ShopInfo, StyleItem, StylistOption } from "./haircut/cards";
export type { PropertyDetailView, PropertySummary, RentalOrderView, StayQuoteView } from "./rental/cards";

/** 新增场景时，把该场景的卡片类型并入联合类型 */
export type Card = CommonCard | HaircutCard | RentalCard;
export type ChatAction = HaircutAction | RentalAction;
export type ChatMessage = CoreChatMessage<Card>;
export type StreamEvent = CoreStreamEvent<Card>;
