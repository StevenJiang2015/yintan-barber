import type { User } from "@/generated/prisma/client";
import { db } from "@/core/db";
import type { ModelTier } from "@/core/llm";
import { listUserProviders } from "@/core/provider";
import { defineScene, type SceneScope } from "@/core/scene";
import {
  formatRentalCardNote,
  RENTAL_QUICK_LABELS,
  RENTAL_SCENE_ID,
  rentalActionSchema,
  type RentalAction,
  type RentalBootstrapData,
  type RentalMessageCard,
  type RentalSlots,
} from "./cards";
import { DEFAULT_CITY_ID, discoverProperties } from "./domain/discovery";
import { normalizeTrafficSource } from "./domain/events";
import { rentalJobHandlers } from "./domain/handlers";
import { orderFullInclude, toRentalOrderView } from "./domain/order";
import { runRentalAction, runRentalFallback, tryRentalFastPath } from "./fallback";
import { reconcileRentalTurn } from "./reconcile";
import {
  buildRentalPromptParts,
  buildRentalSystemPrompt,
  RENTAL_EMPTY_REPLY,
  RENTAL_FALLBACK_SUGGESTIONS,
  type RentalCtx,
} from "./prompt";
import { rentalTools } from "./tools";

/** V0 入口作用域归一化：私域态按 provider:<id> 隔离，聚合态按 city:<cityId> 隔离 */
export function resolveRentalScope(raw?: Record<string, string | undefined>): SceneScope {
  const cityId = (raw?.city || DEFAULT_CITY_ID).trim().toLowerCase().slice(0, 32) || DEFAULT_CITY_ID;
  const providerId = raw?.p?.trim().slice(0, 64) || undefined;
  const mode = raw?.mode === "buy" || raw?.mode === "rent" ? raw.mode : undefined;
  const source = normalizeTrafficSource(raw?.src);
  const scopeKey = providerId ? `provider:${providerId}` : `city:${cityId}`;
  return { scopeKey, cityId, providerId, mode, ...(source ? { source } : {}) };
}

/**
 * 私域入口权威城市推导：
 * 当带了 ?p=<providerId> 且商户存在并设置了 cityId 时，强制以 Provider.cityId 为准
 * （覆盖缺省 "yintan" 或错误 ?city=，同时保持 scopeKey = provider:<id> 不变）。
 */
export async function resolveEffectiveRentalCity<T extends { id: string; name: string; cityId: string | null; phone: string | null; config?: unknown }>(
  scope: SceneScope,
  providerRow: T | null,
): Promise<{ cityId: string; cityRow: { id: string; name: string } | null }> {
  const cityId = providerRow?.cityId || scope.cityId || DEFAULT_CITY_ID;
  const cityRow = await db.city.findUnique({ where: { id: cityId }, select: { id: true, name: true } });
  return { cityId, cityRow };
}

export async function buildRentalBootstrapData(user: User, scope: SceneScope): Promise<RentalBootstrapData> {
  const providerRow = scope.providerId
    ? await db.provider.findFirst({
        where: { id: scope.providerId, sceneId: RENTAL_SCENE_ID, status: "ACTIVE" },
        select: { id: true, name: true, cityId: true, phone: true, config: true },
      })
    : null;
  const { cityId, cityRow } = await resolveEffectiveRentalCity(scope, providerRow);

  const [totalProperties, activeOrderRow, featuredRes, memberships] = await Promise.all([
    db.property.count({
      where: {
        cityId,
        active: true,
        provider: { status: "ACTIVE" },
        ...(scope.providerId ? { providerId: scope.providerId } : {}),
      },
    }),
    db.propertyOrder.findFirst({
      where: {
        userId: user.id,
        status: { in: ["PENDING", "CONFIRMED", "CHECKED_IN"] },
        ...(scope.providerId ? { providerId: scope.providerId } : {}),
      },
      include: orderFullInclude,
      orderBy: { createdAt: "desc" },
    }),
    discoverProperties({
      cityId,
      scopeProviderId: scope.providerId,
      intent: scope.mode === "rent" ? "RENT" : "SALE",
      stayDays: scope.mode === "rent" ? 7 : undefined,
      limit: 3,
    }),
    listUserProviders(user.id, RENTAL_SCENE_ID),
  ]);

  const intro = (providerRow?.config as { intro?: string } | null)?.intro;
  return {
    city: cityRow ?? { id: cityId, name: cityId },
    scopeProvider: providerRow
      ? { id: providerRow.id, name: providerRow.name, phone: providerRow.phone ?? undefined, intro }
      : null,
    mode: scope.mode === "buy" || scope.mode === "rent" ? scope.mode : undefined,
    featured: featuredRes.items,
    totalProperties,
    activeOrder: activeOrderRow ? toRentalOrderView(activeOrderRow) : null,
    managedProviders: memberships.map((m) => ({
      id: m.provider.id,
      name: m.provider.name,
      role: m.role,
    })),
  };
}

/** 双档模型路由：简短补槽走 fast（qwen-turbo），多维选房/对比/咨询走 main（qwen-plus） */
function selectRentalModelTier(_ctx: RentalCtx, text: string): ModelTier {
  const t = text.trim();
  if (t.length <= 12 && !/对比|推荐|哪|怎么选|区别|供暖|小区|买菜|医院|避坑/.test(t)) {
    return "fast";
  }
  return "main";
}

export const rentalScene = defineScene<RentalCtx, RentalSlots, RentalAction, RentalMessageCard>({
  id: RENTAL_SCENE_ID,
  name: "二手房选房与找房",
  actionSchema: rentalActionSchema,
  tools: rentalTools,
  fallbackSuggestions: RENTAL_FALLBACK_SUGGESTIONS,
  emptyReplyText: RENTAL_EMPTY_REPLY,
  jobHandlers: rentalJobHandlers,
  resolveScope: resolveRentalScope,
  bootstrap: buildRentalBootstrapData,
  selectModelTier: selectRentalModelTier,

  async loadContext(user, slots, scope) {
    const resolved = scope ?? resolveRentalScope();
    const provider = resolved.providerId
      ? await db.provider.findFirst({
          where: { id: resolved.providerId, sceneId: RENTAL_SCENE_ID, status: "ACTIVE" },
          select: { id: true, name: true, cityId: true, phone: true, wechatId: true },
        })
      : null;
    const [{ cityId, cityRow: city }, activeStaff] = await Promise.all([
      resolveEffectiveRentalCity(resolved, provider),
      provider
        ? db.viewingStaff.findMany({
            where: { providerId: provider.id, active: true },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            select: { name: true },
          })
        : Promise.resolve([]),
    ]);
    return {
      user,
      scope: resolved,
      cityId: city?.id ?? cityId,
      cityName: city?.name ?? cityId,
      provider: provider ? { ...provider, activeStaffNames: activeStaff.map((s) => s.name) } : null,
      slots,
    };
  },

  systemPrompt: buildRentalSystemPrompt,
  buildPromptParts: buildRentalPromptParts,
  formatCardForLLM: formatRentalCardNote,
  tryFastPath: tryRentalFastPath,
  runAction: runRentalAction,
  reconcileTurn: reconcileRentalTurn,
  runFallback: runRentalFallback,

  async userMessageForAction(action) {
    switch (action.type) {
      case "quick":
        return { content: RENTAL_QUICK_LABELS[action.name] };
      case "refine_discover":
        if (action.intent === "SALE") return { content: "切换看买卖房源" };
        if (action.stayDays) return { content: `按住 ${action.stayDays} 天重算对比` };
        if (action.hasVideo) return { content: "只看有实拍视频的房源" };
        if (action.seaView) return { content: "只要看海房源" };
        return { content: "按新条件重新对比" };
      case "view_property":
        return { content: "查看这套房源的图文与实拍视频" };
      case "compare_properties":
        return {
          content: action.summarize
            ? `AI 帮我对比选中的 ${action.propertyIds.length} 套房源`
            : `对比选中的 ${action.propertyIds.length} 套房源`,
        };
      case "open_viewing_picker":
        return { content: action.preferredMode === "VIDEO" ? "预约微信视频实时带看" : "预约看这套房" };
      case "pick_viewing_slot":
        return {
          content: `预约 ${action.date.slice(5).replace("-", "/")} ${action.time} · ${
            action.viewingMode === "VIDEO" ? "微信视频带看" : "实地看房"
          }`,
        };
      case "open_stay_calendar":
        return { content: action.days ? `查空房并按 ${action.days} 天算价` : "查看空房日历与算价" };
      case "pick_stay_dates":
        return { content: `选择入住 ${action.checkIn} 至 ${action.checkOut}` };
      case "show_order":
        return { content: "查看我的意向单" };
      case "community_guide":
        return { content: "查看小区配套与攻略" };
    }
  },
});
