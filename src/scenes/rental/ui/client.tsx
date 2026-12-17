"use client";

import { ChevronRight, Home, Phone, RotateCcw } from "lucide-react";
import type { SceneClientConfig, SceneHeaderProps, SceneStatusBannerProps } from "@/components/chat/types";
import type { ChatMessage } from "@/scenes/cards";
import { RENTAL_QUICK_LABELS, RENTAL_SCENE_ID, type RentalBootstrapData } from "../cards";
import { RentalMediaLightboxHost } from "./MediaLightbox";
import { RentalStatusPill } from "./OrderCards";

const DEFAULT_SUGGESTIONS = [
  "对比过冬供暖好房",
  "按天/月租房推荐",
  "对比热销海景房",
  "只看有实拍视频",
] as const;

function RentalHeader({ data, busy, sendAction, onReset }: SceneHeaderProps<RentalBootstrapData>) {
  const title = data.scopeProvider
    ? `${data.scopeProvider.name} · 专属找房`
    : `${data.city.name} · 旅居看房/租房 AI`;

  const subtitle = data.scopeProvider
    ? data.scopeProvider.intro || "私域专属房源 · 看房带看与按天租房一站直达"
    : `同城聚合 · 共 ${data.totalProperties} 套核实房源 · 先租后买/一问即对比`;

  return (
    <>
      <header className="z-20 shrink-0 border-b border-gray-200/80 bg-white/95 px-4 py-3 backdrop-blur-md">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-teal-700 text-white shadow-2xs">
                <Home className="h-4 w-4" />
              </span>
              <h1 className="truncate text-[15px] font-bold tracking-tight text-gray-900">{title}</h1>
            </div>
            <p className="mt-1 truncate text-[11px] text-gray-500">{subtitle}</p>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {data.scopeProvider?.phone && (
              <a
                href={`tel:${data.scopeProvider.phone}`}
                aria-label="联系商户顾问"
                title={`拨打 ${data.scopeProvider.phone}`}
                className="flex h-9 w-9 items-center justify-center rounded-full border border-gray-200 bg-gray-50 text-gray-700 transition hover:border-teal-200 hover:bg-teal-50 hover:text-teal-700"
              >
                <Phone className="h-4 w-4" />
              </a>
            )}
            <button
              type="button"
              onClick={onReset}
              disabled={busy}
              aria-label="重新开始对话"
              title="重新开始对话"
              className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border border-gray-200 bg-gray-50 text-gray-700 transition hover:border-amber-200 hover:bg-amber-50 hover:text-amber-700 disabled:opacity-50"
            >
              <RotateCcw className="h-4 w-4" />
            </button>
          </div>
        </div>
      </header>
      {/* 全页唯一单实例视频/大图播放器宿主 */}
      <RentalMediaLightboxHost sendAction={sendAction} />
    </>
  );
}

function RentalStatusBanner({ data, busy, sendAction }: SceneStatusBannerProps<RentalBootstrapData>) {
  const active = data.activeOrder;
  if (!active) return null;
  return (
    <button
      type="button"
      disabled={busy}
      onClick={() => sendAction({ type: "show_order", orderId: active.id }, { role: "user", content: "查看我的意向单" })}
      className="flex w-full shrink-0 cursor-pointer items-center justify-between gap-2 border-b border-teal-100 bg-teal-50/80 px-4 py-2 text-left text-xs transition hover:bg-teal-50"
    >
      <span className="flex min-w-0 items-center gap-2 truncate text-teal-950">
        <RentalStatusPill order={active} />
        <span className="truncate font-medium tabular-nums">
          {active.communityName} · {active.scheduleText}
        </span>
      </span>
      <ChevronRight className="h-4 w-4 shrink-0 text-teal-700/70" />
    </button>
  );
}

export const rentalClientConfig: SceneClientConfig<RentalBootstrapData> = {
  id: RENTAL_SCENE_ID,
  defaultSuggestions: DEFAULT_SUGGESTIONS,
  Header: RentalHeader,
  StatusBanner: RentalStatusBanner,

  parseScope(params) {
    const out: Record<string, string> = {};
    const city = params.get("city");
    const p = params.get("p");
    const mode = params.get("mode");
    if (city) out.city = city;
    if (p) out.p = p;
    if (mode === "buy" || mode === "rent") out.mode = mode;
    return out;
  },

  buildInitialMessages({ data, messages }) {
    const intent = data.mode === "buy" ? "SALE" : "RENT";
    const welcomeText = data.scopeProvider
      ? `您好！欢迎来到「${data.scopeProvider.name}」。直接告诉我您的买房、租房或过冬条件，我帮您一次对比房源并算清阶梯价：`
      : `您好！我是${data.city.name}旅居看房/租房 AI 顾问。直接用自然语言告诉我需求（例如“冬天带父母住俩月，要供暖好买菜方便、电梯两居”），一句帮您对比好房：`;

    const welcomeMsg: ChatMessage = {
      id: "rental-welcome",
      role: "assistant",
      content: welcomeText,
      cards: data.featured.length
        ? [
            {
              type: "property_comparison",
              intent,
              stayRange: intent === "RENT" && data.featured[0]?.rentQuote
                ? {
                    checkIn: data.featured[0].rentQuote.checkIn,
                    checkOut: data.featured[0].rentQuote.checkOut,
                    days: data.featured[0].rentQuote.days,
                  }
                : undefined,
              items: data.featured,
              chips: [
                { label: intent === "RENT" ? "切换看买卖房" : "切换看按天租房", action: { type: "refine_discover", intent: intent === "RENT" ? "SALE" : "RENT", stayDays: 30 } },
                { label: "只看有实拍视频", action: { type: "refine_discover", intent, hasVideo: true } },
              ],
            },
          ]
        : undefined,
      createdAt: "",
    };

    return [welcomeMsg, ...messages];
  },

  handleSuggestion(label, { sendAction }) {
    if (label === RENTAL_QUICK_LABELS.compare_winter) {
      sendAction({ type: "quick", name: "compare_winter" }, { role: "user", content: label });
      return true;
    }
    if (label === RENTAL_QUICK_LABELS.compare_buy) {
      sendAction({ type: "quick", name: "compare_buy" }, { role: "user", content: label });
      return true;
    }
    if (label === RENTAL_QUICK_LABELS.compare_rent) {
      sendAction({ type: "quick", name: "compare_rent" }, { role: "user", content: label });
      return true;
    }
    if (label === RENTAL_QUICK_LABELS.video_only) {
      sendAction({ type: "quick", name: "video_only" }, { role: "user", content: label });
      return true;
    }
    if (label === RENTAL_QUICK_LABELS.my_orders) {
      sendAction({ type: "quick", name: "my_orders" }, { role: "user", content: label });
      return true;
    }
    return false;
  },
};
