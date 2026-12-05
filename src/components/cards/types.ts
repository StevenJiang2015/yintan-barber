import type { ComponentType } from "react";
import type { Card, ChatMessage, StyleItem } from "@/scenes/cards";
import type { Session } from "../api";

/** 卡片组件可用的交互回调（由对话页提供） */
export type CardHandlers = {
  session: Session | null;
  busy: boolean;
  onPick: (style: StyleItem) => void;
  onPickSlot: (slot: { date: string; time: string; people: number; stylistName?: string }) => void;
  onReply: (text: string) => void;
  onBooked: (messages: ChatMessage[]) => void;
  refresh: () => void;
  openGallery: (gender?: string) => void;
};

export type CardRenderer<C> = ComponentType<{ card: C; h: CardHandlers }>;

/** 场景声明的渲染器映射：每个卡片 type 必须有对应组件（编译期检查） */
export type CardRendererMap<C extends { type: string }> = { [K in C["type"]]: CardRenderer<Extract<C, { type: K }>> };

/** 注册表（类型擦除后按 type 查找） */
export type CardRendererRegistry = Record<string, CardRenderer<Card>>;

export function toRegistry<C extends { type: string }>(map: CardRendererMap<C>): CardRendererRegistry {
  return map as unknown as CardRendererRegistry;
}
