"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";
import { ChevronRight, Home, LayoutGrid, Phone, RotateCcw } from "lucide-react";
import type { SceneClientConfig, SceneHeaderProps, SceneStatusBannerProps } from "@/components/chat/types";
import type { ChatMessage } from "@/scenes/cards";
import { RENTAL_QUICK_LABELS, RENTAL_SCENE_ID, type RentalBootstrapData } from "../cards";
import { DEFAULT_CITY_PROFILE, formatCityWelcome, getRentalCityProfile } from "../domain/city-profile";
import {
  buildRentalQuery,
  RENTAL_COMPARE_EVENT,
  RENTAL_COMPARE_STORAGE,
  RENTAL_VIEW_STORAGE,
  type PendingRentalCompare,
  type PendingRentalView,
} from "./compare-pick";
import { RentalMediaLightboxHost } from "./MediaLightbox";
import RentalMerchantPanel from "./MerchantPanel";
import { RentalStatusPill } from "./OrderCards";

const DEFAULT_SUGGESTIONS = DEFAULT_CITY_PROFILE.defaultSuggestions;

function RentalHeader({ data, busy, sendAction, onReset }: SceneHeaderProps<RentalBootstrapData>) {
  const cityProfile = getRentalCityProfile(data.city.id);
  const title = data.scopeProvider
    ? `${data.scopeProvider.name}`
    : `${data.city.name} · ${cityProfile.tagline}`;

  const subtitle = data.scopeProvider
    ? data.scopeProvider.intro || "私域专属房源 · 一站直达"
    : `同城聚合 · 共 ${data.totalProperties} 套核实房源 · 先租后买/一问即对比`;

  const listingsHref = `/rental/listings${buildRentalQuery({
    city: data.city.id,
    p: data.scopeProvider?.id ?? null,
    mode: data.mode ?? null,
    src: typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("src") : null,
  })}`;

  const isMerchant = Boolean(data.managedProviders && data.managedProviders.length > 0);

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
            <Link
              href={listingsHref}
              aria-label="浏览房源库"
              className="inline-flex items-center gap-1 rounded-full border border-gray-200 bg-gray-50 px-2.5 py-1.5 text-xs font-semibold text-gray-700 transition hover:border-teal-200 hover:bg-teal-50 hover:text-teal-800"
            >
              <LayoutGrid className="h-3.5 w-3.5" />
              房源库
            </Link>
            {isMerchant && (
              <Link
                href="/rental?m=list"
                aria-label="房产商家工作台"
                className="rounded-full border border-teal-200 bg-teal-50 px-2.5 py-1.5 text-xs font-semibold text-teal-800 hover:bg-teal-100"
              >
                商家
              </Link>
            )}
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
  getPlaceholder: (data) => (data.scopeProvider ? "输入“商家名”，“商家电话”和“房产顾问”" : ""),

  renderOverlayMode(params) {
    const m = params.get("m");
    const mb = params.get("mb");
    if (m || mb) {
      const tabMap: Record<string, "orders" | "properties" | "blocks" | "staff" | "reports"> = {
        list: "orders",
        properties: "properties",
        drafts: "properties",
        blocks: "blocks",
        staff: "staff",
        reports: "reports",
      };
      const mappedTab = m && m in tabMap ? tabMap[m] : "orders";
      const isNamedTab = Boolean(m && m in tabMap);
      return (
        <RentalMerchantPanel
          orderId={m && !isNamedTab ? m : null}
          token={params.get("t")}
          bindToken={mb}
          initialTab={mappedTab}
          initialDraftId={params.get("d")}
        />
      );
    }
    return null;
  },

  parseScope(params) {
    const out: Record<string, string> = {};
    const city = params.get("city");
    const p = params.get("p");
    const mode = params.get("mode");
    const src = params.get("src");
    if (city) out.city = city;
    if (p) out.p = p;
    if (mode === "buy" || mode === "rent") out.mode = mode;
    if (src) out.src = src;
    return out;
  },

  buildInitialMessages({ data, messages }) {
    const intent = data.mode === "rent" ? "RENT" : "SALE";
    const cityProfile = getRentalCityProfile(data.city.id);
    const welcomeText = data.scopeProvider
      ? intent === "RENT"
        ? `您好！欢迎来到「${data.scopeProvider.name}」。直接告诉我您的按天租房或长住条件，我帮您一次对比房源并算清阶梯价：`
        : `您好！欢迎来到「${data.scopeProvider.name}」。直接告诉我您的买房预算、户型或看房条件，我帮您一次对比精选在售好房：`
      : formatCityWelcome(intent === "RENT" ? cityProfile.welcomeRent : cityProfile.welcomeSale, data.city.name);

    const welcomeMsg: ChatMessage = {
      id: "rental-welcome",
      role: "assistant",
      content: welcomeText,
      cards: data.featured.length
        ? [
            {
              type: "property_comparison",
              intent,
              stayRange:
                intent === "RENT" && data.featured[0]?.rentQuote
                  ? {
                      checkIn: data.featured[0].rentQuote.checkIn,
                      checkOut: data.featured[0].rentQuote.checkOut,
                      days: data.featured[0].rentQuote.days,
                    }
                  : undefined,
              items: data.featured,
              chips: [
                {
                  label: intent === "RENT" ? "切换看买卖房" : "切换看按天租房",
                  action: { type: "refine_discover", intent: intent === "RENT" ? "SALE" : "RENT", stayDays: 30 },
                },
                { label: "只看有实拍视频", action: { type: "refine_discover", intent, hasVideo: true } },
              ],
            },
          ]
        : undefined,
      createdAt: "",
    };

    return [welcomeMsg, ...messages];
  },

  handleSuggestion(label, { sendAction, navigate }) {
    if (label === "浏览全部房源") {
      const sp = new URLSearchParams(window.location.search);
      const qs = buildRentalQuery({
        city: sp.get("city"),
        p: sp.get("p"),
        mode: sp.get("mode"),
      });
      navigate(`/rental/listings${qs}`);
      return true;
    }
    if (label === RENTAL_QUICK_LABELS.compare_winter || label === DEFAULT_CITY_PROFILE.quickLabels.compare_winter) {
      sendAction({ type: "quick", name: "compare_winter" }, { role: "user", content: label });
      return true;
    }
    if (label === RENTAL_QUICK_LABELS.compare_buy || label === DEFAULT_CITY_PROFILE.quickLabels.compare_buy) {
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

  useSceneEffects({ ready, sendAction }) {
    const handledPropRef = useRef<string | null>(null);

    // P0-4: 支持单套房直达深链 /rental?p=<providerId>&prop=<propertyId>（触发一次并移除 URL 上的 prop，保留 p/src）
    useEffect(() => {
      if (!ready) return;
      const sp = new URLSearchParams(window.location.search);
      const propId = sp.get("prop")?.trim();
      if (!propId || handledPropRef.current === propId) return;
      handledPropRef.current = propId;
      sp.delete("prop");
      const nextQs = sp.toString();
      window.history.replaceState(null, "", `${window.location.pathname}${nextQs ? `?${nextQs}` : ""}`);
      sendAction(
        { type: "view_property", propertyId: propId },
        { role: "user", content: "查看这套房源详情" },
      );
    }, [ready, sendAction]);

    // 从 /rental/listings 带回「勾选 AI 对比」或「查看单套详情」事件
    useEffect(() => {
      if (!ready) return;
      const consume = () => {
        const rawCompare = sessionStorage.getItem(RENTAL_COMPARE_STORAGE);
        if (rawCompare) {
          sessionStorage.removeItem(RENTAL_COMPARE_STORAGE);
          try {
            const picked = JSON.parse(rawCompare) as PendingRentalCompare;
            if (Array.isArray(picked.propertyIds) && picked.propertyIds.length >= 2) {
              sendAction(
                {
                  type: "compare_properties",
                  propertyIds: picked.propertyIds.slice(0, 3),
                  intent: picked.intent,
                  stayDays: picked.stayDays,
                  summarize: true,
                },
                { role: "user", content: `AI 帮我对比选中的 ${Math.min(picked.propertyIds.length, 3)} 套房源` },
              );
              return;
            }
          } catch {
            // 忽略损坏缓存
          }
        }

        const rawView = sessionStorage.getItem(RENTAL_VIEW_STORAGE);
        if (rawView) {
          sessionStorage.removeItem(RENTAL_VIEW_STORAGE);
          try {
            const picked = JSON.parse(rawView) as PendingRentalView;
            if (picked.propertyId) {
              sendAction(
                { type: "view_property", propertyId: picked.propertyId },
                { role: "user", content: picked.title ? `查看房源：${picked.title}` : "查看房源详情" },
              );
            }
          } catch {
            // 忽略损坏缓存
          }
        }
      };

      consume();
      window.addEventListener(RENTAL_COMPARE_EVENT, consume);
      return () => window.removeEventListener(RENTAL_COMPARE_EVENT, consume);
    }, [ready, sendAction]);
  },
};
