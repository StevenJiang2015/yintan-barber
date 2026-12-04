"use client";

import type { CardRendererRegistry } from "@/components/cards/types";
import { haircutCardRenderers } from "./haircut/ui/CardView";

// 前端卡片渲染器注册表：新增场景时把它的渲染器合并进来，卡片 type 不允许重名。
function merge(...maps: CardRendererRegistry[]): CardRendererRegistry {
  const out: CardRendererRegistry = {};
  for (const map of maps) {
    for (const [type, renderer] of Object.entries(map)) {
      if (out[type]) throw new Error(`重复的卡片类型: ${type}`);
      out[type] = renderer;
    }
  }
  return out;
}

export const sceneCardRenderers: CardRendererRegistry = merge(haircutCardRenderers);
