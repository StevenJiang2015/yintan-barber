"use client";

import Link from "next/link";
import { useEffect } from "react";
import { ChevronRight, MapPin, Phone, RotateCcw, Scissors } from "lucide-react";
import type { SceneClientConfig, SceneHeaderProps, SceneStatusBannerProps } from "@/components/chat/types";
import { PICK_EVENT, PICK_STORAGE } from "@/components/pick";
import type { ChatMessage } from "@/scenes/cards";
import { HAIRCUT_SCENE_ID, type HaircutBootstrapData, type StyleItem } from "../cards";
import { StatusPill } from "./BookingCards";
import MerchantPanel from "./MerchantPanel";

const DEFAULT_SUGGESTIONS = ["精选发型", "预约理发", "门店地址", "营业时间"] as const;

const QUICK_LABELS = {
  styles: "精选发型",
  book: "预约理发",
  shop: "门店地址",
} as const;

function HaircutHeader({ data, busy, sendAction, onReset }: SceneHeaderProps<HaircutBootstrapData>) {
  const quickShop = () => sendAction({ type: "quick", name: "shop" }, { role: "user", content: QUICK_LABELS.shop });

  return (
    <header className="z-20 shrink-0 border-b border-gray-200/80 bg-white/95 px-4 py-3 backdrop-blur-md">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-teal-700 text-white shadow-2xs">
              <Scissors className="h-4 w-4" />
            </span>
            <h1 className="truncate text-[15px] font-bold tracking-tight text-gray-900">
              {data.shop.name} · AI 预约助手
            </h1>
          </div>

          <div className="mt-1.5 flex items-center gap-2 text-[11px] text-gray-500">
            <span className="inline-flex shrink-0 items-center gap-1 font-medium text-emerald-700 tabular-nums">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" />
              营业中 · {data.shop.hoursText.replace(/（.*?）/, "")}
            </span>
            <span className="text-gray-300">|</span>
            <button
              type="button"
              onClick={quickShop}
              disabled={busy}
              className="inline-flex min-w-0 cursor-pointer items-center gap-0.5 truncate text-left hover:text-teal-700"
            >
              <MapPin className="h-3 w-3 shrink-0 text-gray-400" />
              <span className="truncate">{data.shop.address}</span>
            </button>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {data.isOwner && (
            <Link
              aria-label="商家模式"
              href="/?m=list"
              className="rounded-full border border-teal-200 bg-teal-50 px-2.5 py-1.5 text-xs font-semibold text-teal-800 hover:bg-teal-100"
            >
              商家
            </Link>
          )}
          <a
            href={`tel:${data.shop.phone}`}
            aria-label="拨打门店电话"
            title={`拨打 ${data.shop.phone}`}
            className="flex h-9 w-9 items-center justify-center rounded-full border border-gray-200 bg-gray-50 text-gray-700 transition hover:border-teal-200 hover:bg-teal-50 hover:text-teal-700 active:scale-95"
          >
            <Phone className="h-4 w-4" />
          </a>
          <button
            type="button"
            onClick={onReset}
            disabled={busy}
            aria-label="重新开始对话"
            title="重新开始对话"
            className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border border-gray-200 bg-gray-50 text-gray-700 transition hover:border-amber-200 hover:bg-amber-50 hover:text-amber-700 active:scale-95 disabled:opacity-50"
          >
            <RotateCcw className="h-4 w-4" />
          </button>
        </div>
      </div>
    </header>
  );
}

function HaircutStatusBanner({ data, busy, sendAction }: SceneStatusBannerProps<HaircutBootstrapData>) {
  const active = data.active;
  if (!active) return null;
  return (
    <button
      type="button"
      onClick={() => sendAction({ type: "show_booking", bookingId: active.id }, { role: "user", content: "查看我的预约" })}
      disabled={busy}
      className="flex w-full shrink-0 cursor-pointer items-center justify-between gap-2 border-b border-teal-100 bg-teal-50/80 px-4 py-2 text-left text-xs transition hover:bg-teal-50"
    >
      <span className="flex min-w-0 items-center gap-2 truncate text-teal-950">
        <StatusPill b={active} />
        <span className="truncate font-medium tabular-nums">{active.startText}</span>
      </span>
      <ChevronRight className="h-4 w-4 shrink-0 text-teal-700/70" />
    </button>
  );
}

export const haircutClientConfig: SceneClientConfig<HaircutBootstrapData> = {
  id: HAIRCUT_SCENE_ID,
  defaultSuggestions: DEFAULT_SUGGESTIONS,
  Header: HaircutHeader,
  StatusBanner: HaircutStatusBanner,
  getPlaceholder: () => "输入“剪发”“地址”或“营业时间”...",

  renderOverlayMode(params) {
    const m = params.get("m");
    const mb = params.get("mb");
    if (m || mb) {
      return <MerchantPanel bookingId={m && m !== "list" ? m : null} token={params.get("t")} bindToken={mb} />;
    }
    return null;
  },

  buildInitialMessages({ data, params, messages }) {
    const welcomeMsg: ChatMessage = {
      id: "welcome-intro",
      role: "assistant",
      content: `您好！欢迎来到${data.shop.name}。我是您的 AI 预约助手，直接点选下方发型即可 30 秒完成预约：`,
      cards: data.featuredStyles.length
        ? [{ type: "styles", items: data.featuredStyles, total: data.totalStyles }]
        : undefined,
      createdAt: "",
    };

    const base = [welcomeMsg, ...messages];
    const reviewId = params.get("r");
    if (!reviewId || base.some((x) => x.cards?.some((c) => c.type === "review" && c.bookingId === reviewId))) {
      return base;
    }
    return [
      ...base,
      {
        id: `review-${reviewId}`,
        role: "event",
        cards: [{ type: "review", bookingId: reviewId, title: "本次服务" }],
        createdAt: "",
      },
    ];
  },

  handleSuggestion(label, { sendAction, navigate }) {
    if (label === "查看全部发型") {
      navigate("/gallery");
      return true;
    }
    if (label === "精选发型") {
      sendAction({ type: "quick", name: "styles" }, { role: "user", content: QUICK_LABELS.styles });
      return true;
    }
    if (label === "预约理发") {
      sendAction({ type: "quick", name: "book" }, { role: "user", content: QUICK_LABELS.book });
      return true;
    }
    if (label === "门店地址") {
      sendAction({ type: "quick", name: "shop" }, { role: "user", content: QUICK_LABELS.shop });
      return true;
    }
    return false;
  },

  useSceneEffects({ ready, sendAction }) {
    // 图库“选这款，带回对话”：全屏层模式通过事件，直接打开图库页时通过 sessionStorage
    useEffect(() => {
      if (!ready) return;
      const consume = () => {
        const raw = sessionStorage.getItem(PICK_STORAGE);
        if (!raw) return;
        sessionStorage.removeItem(PICK_STORAGE);
        const style = JSON.parse(raw) as StyleItem;
        sendAction(
          { type: "pick_style", styleId: style.id },
          { role: "user", cards: [{ type: "picked_style", style }] },
        );
      };
      consume();
      window.addEventListener(PICK_EVENT, consume);
      return () => window.removeEventListener(PICK_EVENT, consume);
    }, [ready, sendAction]);
  },
};
