import { db } from "@/core/db";
import { defineScene } from "@/core/scene";
import { dayLabel } from "@/core/time";
import {
  formatHaircutCardNote,
  HAIRCUT_QUICK_LABELS,
  HAIRCUT_SCENE_ID,
  haircutActionSchema,
  type HaircutAction,
  type HaircutMessageCard,
  type HaircutSlots,
} from "./cards";
import { haircutJobHandlers } from "./domain/handlers";
import { interceptHaircutReview, runHaircutAction, runHaircutFallback } from "./fallback";
import { buildHaircutSystemPrompt, HAIRCUT_EMPTY_REPLY, HAIRCUT_FALLBACK_SUGGESTIONS, type HaircutCtx } from "./prompt";
import { haircutTools, loadHaircutCtx, toStyleItem } from "./tools";

// 理发预约场景插件（服务端）。前端卡片渲染器见 ./ui/CardView.tsx，经 src/scenes/ui.ts 注册。
export const haircutScene = defineScene<HaircutCtx, HaircutSlots, HaircutAction, HaircutMessageCard>({
  id: HAIRCUT_SCENE_ID,
  name: "理发预约",
  actionSchema: haircutActionSchema,
  tools: haircutTools,
  fallbackSuggestions: HAIRCUT_FALLBACK_SUGGESTIONS,
  emptyReplyText: HAIRCUT_EMPTY_REPLY,
  jobHandlers: haircutJobHandlers,
  loadContext: loadHaircutCtx,
  systemPrompt: buildHaircutSystemPrompt,
  formatCardForLLM: formatHaircutCardNote,
  interceptText: interceptHaircutReview,
  runAction: runHaircutAction,
  runFallback: runHaircutFallback,

  async userMessageForAction(action) {
    if (action.type === "pick_style") {
      const style = await db.style.findUnique({ where: { id: action.styleId }, include: { service: true } });
      if (style) return { cards: [{ type: "picked_style", style: toStyleItem(style) }] };
      return { content: "选一款发型" };
    }
    if (action.type === "show_booking") {
      return { content: "查看我的预约" };
    }
    if (action.type === "quick") {
      return { content: HAIRCUT_QUICK_LABELS[action.name] };
    }
    if (action.type === "pick_slot") {
      const stylist = action.stylistName ? ` · ${action.stylistName}` : "";
      return { content: `选择 ${dayLabel(action.date)} ${action.time} · ${action.people ?? 1}人${stylist}` };
    }
    return { content: action.gender === "female" ? "看女士发型" : action.gender === "male" ? "看男士发型" : "看发型" };
  },
});
