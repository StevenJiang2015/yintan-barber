"use client";

import type { CardRendererRegistry } from "@/components/cards/types";
import type { SceneClientConfig } from "@/components/chat/types";
import { haircutCardRenderers } from "./haircut/ui/CardView";
import { haircutClientConfig } from "./haircut/ui/client";
import { rentalCardRenderers } from "./rental/ui/CardView";
import { rentalClientConfig } from "./rental/ui/client";

// 前端卡片渲染器与场景客户端配置注册表：新增场景时在此各加一项，type 与 id 均不允许重名。
function mergeRenderers(...maps: CardRendererRegistry[]): CardRendererRegistry {
  const out: CardRendererRegistry = {};
  for (const map of maps) {
    for (const [type, renderer] of Object.entries(map)) {
      if (out[type]) throw new Error(`重复的卡片类型: ${type}`);
      out[type] = renderer;
    }
  }
  return out;
}

function toClientEntry<TData>(cfg: SceneClientConfig<TData>): SceneClientConfig<unknown> {
  return cfg as unknown as SceneClientConfig<unknown>;
}

function registerClients(...configs: SceneClientConfig<unknown>[]): Record<string, SceneClientConfig<unknown>> {
  const out: Record<string, SceneClientConfig<unknown>> = {};
  for (const cfg of configs) {
    if (out[cfg.id]) throw new Error(`重复的场景客户端配置: ${cfg.id}`);
    out[cfg.id] = cfg;
  }
  return out;
}

export const sceneCardRenderers: CardRendererRegistry = mergeRenderers(haircutCardRenderers, rentalCardRenderers);

export const sceneClients: Record<string, SceneClientConfig<unknown>> = registerClients(
  toClientEntry(haircutClientConfig),
  toClientEntry(rentalClientConfig),
);

export function getSceneClient(sceneId: string): SceneClientConfig<unknown> {
  const cfg = sceneClients[sceneId];
  if (!cfg) throw new Error(`未注册前端场景配置: ${sceneId}`);
  return cfg;
}
