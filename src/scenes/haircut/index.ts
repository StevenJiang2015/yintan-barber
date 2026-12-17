import type { User } from "@/generated/prisma/client";
import { db } from "@/core/db";
import { imageUrl } from "@/core/media";
import { defineScene } from "@/core/scene";
import { dayLabel } from "@/core/time";
import {
  formatHaircutCardNote,
  HAIRCUT_QUICK_LABELS,
  HAIRCUT_SCENE_ID,
  haircutActionSchema,
  type HaircutAction,
  type HaircutBootstrapData,
  type HaircutMessageCard,
  type HaircutSlots,
} from "./cards";
import { haircutJobHandlers } from "./domain/handlers";
import { findOwnedShops } from "./domain/merchant";
import { getShop, toShopInfo } from "./domain/shop";
import { bookingInclude, toBookingView } from "./domain/view";
import { interceptHaircutReview, runHaircutAction, runHaircutFallback } from "./fallback";
import {
  buildHaircutPromptParts,
  buildHaircutSystemPrompt,
  HAIRCUT_EMPTY_REPLY,
  HAIRCUT_FALLBACK_SUGGESTIONS,
  type HaircutCtx,
} from "./prompt";
import { findStyles, haircutTools, loadHaircutCtx, toStyleItem } from "./tools";

type Banner = { kind: "style" | "shop"; image: string; styleId?: string; title?: string };

/** 构建理发场景页面启动数据（供 /api/scenes/haircut/bootstrap 与兼容接口 /api/session 共用） */
export async function buildHaircutBootstrapData(user: User): Promise<HaircutBootstrapData> {
  const shop = await getShop();
  const [active, featured, ownedShops] = await Promise.all([
    db.booking.findFirst({
      where: { userId: user.id, status: { in: ["PENDING", "CONFIRMED"] }, endAt: { gt: new Date() } },
      include: bookingInclude,
      orderBy: { startAt: "asc" },
    }),
    findStyles(shop.id, { take: 6 }),
    findOwnedShops(user),
  ]);
  return {
    shop: {
      ...toShopInfo(shop),
      intro: shop.intro,
      banners: (shop.banners as Banner[]).map((b) => ({ ...b, img: imageUrl(b.image, 750, b.title) })),
    },
    featuredStyles: featured.items,
    totalStyles: featured.total,
    isOwner: ownedShops.length > 0,
    active: active ? toBookingView(active) : null,
  };
}

// 理发预约场景插件（服务端）。前端卡片渲染器与客户端配置见 ./ui/CardView.tsx 与 ./ui/client.tsx。
export const haircutScene = defineScene<HaircutCtx, HaircutSlots, HaircutAction, HaircutMessageCard>({
  id: HAIRCUT_SCENE_ID,
  name: "理发预约",
  actionSchema: haircutActionSchema,
  tools: haircutTools,
  fallbackSuggestions: HAIRCUT_FALLBACK_SUGGESTIONS,
  emptyReplyText: HAIRCUT_EMPTY_REPLY,
  jobHandlers: haircutJobHandlers,
  bootstrap: (user) => buildHaircutBootstrapData(user),
  loadContext: loadHaircutCtx,
  systemPrompt: buildHaircutSystemPrompt,
  buildPromptParts: buildHaircutPromptParts,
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
