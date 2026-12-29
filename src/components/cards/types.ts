import type { ComponentType } from "react";
import type { Card, ChatMessage } from "@/scenes/cards";
import type { BootstrapEnvelope } from "../api";

export type OptimisticUserBubble = Omit<ChatMessage, "id" | "createdAt">;

/** 卡片组件可用的通用交互回调（与具体业务场景彻底解耦） */
export type CardHandlers = {
  bootstrap: BootstrapEnvelope<unknown> | null;
  busy: boolean;
  sendText: (text: string) => void;
  sendAction: (action: unknown, optimisticBubble: OptimisticUserBubble) => void;
  onCommitted: (messages: ChatMessage[]) => void;
  refresh: () => void;
  navigate: (href: string) => void;
};

export type CardRenderer<C> = ComponentType<{ card: C; h: CardHandlers }>;

/** 场景声明的渲染器映射：每个卡片 type 必须有对应组件（编译期检查） */
export type CardRendererMap<C extends { type: string }> = { [K in C["type"]]: CardRenderer<Extract<C, { type: K }>> };

/** 注册表（类型擦除后按 type 查找） */
export type CardRendererRegistry = Record<string, CardRenderer<Card>>;

export function toRegistry<C extends { type: string }>(map: CardRendererMap<C>): CardRendererRegistry {
  return map as unknown as CardRendererRegistry;
}
