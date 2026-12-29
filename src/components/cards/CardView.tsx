"use client";

import { isCommonCard } from "@/core/cards";
import type { Card } from "@/scenes/cards";
import { sceneCardRenderers } from "@/scenes/ui";
import { KnowledgeSourcesCard } from "./KnowledgeSourcesCard";
import { NoticeCard } from "./NoticeCard";
import type { CardHandlers } from "./types";

/** 核心通用卡片直接渲染；其余按 type 查场景渲染器注册表；未知类型静默忽略（前后端版本不一致时不崩溃） */
export default function CardView({ card, h }: { card: Card; h: CardHandlers }) {
  if (isCommonCard(card)) {
    if (card.type === "notice") return <NoticeCard card={card} h={h} />;
    return <KnowledgeSourcesCard card={card} />;
  }
  const Renderer = sceneCardRenderers[card.type];
  return Renderer ? <Renderer card={card} h={h} /> : null;
}
