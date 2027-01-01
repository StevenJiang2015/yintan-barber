"use client";

import { useEffect, useState } from "react";
import { Calendar, ChevronLeft, ChevronRight, Play, Video, X } from "lucide-react";
import type { CardHandlers } from "@/components/cards/types";
import type { RentalMediaItem } from "../cards";
import { RentalImage } from "./RentalImage";

export type LightboxPayload = {
  propertyId: string;
  propertyTitle: string;
  saleEnabled: boolean;
  rentEnabled: boolean;
  items: RentalMediaItem[];
  initialIndex?: number;
};

type Listener = (payload: LightboxPayload | null) => void;
const listeners = new Set<Listener>();

/** 打开全局单实例图文/视频播放器（确保全页面同一时刻最多仅挂载 1 个 <video> 标签） */
export function openRentalMediaLightbox(payload: LightboxPayload) {
  for (const fn of listeners) fn(payload);
}

/** 全局单实例播放器宿主：挂载于场景顶栏，关闭即彻底卸载 <video> 释放微信 H5 解码器内存 */
export function RentalMediaLightboxHost({ sendAction }: { sendAction: CardHandlers["sendAction"] }) {
  const [payload, setPayload] = useState<LightboxPayload | null>(null);
  const [index, setIndex] = useState(0);
  const [videoFallback, setVideoFallback] = useState(false);

  useEffect(() => {
    const onOpen: Listener = (next) => {
      setPayload(next);
      setIndex(next?.initialIndex ?? 0);
      setVideoFallback(false);
    };
    listeners.add(onOpen);
    return () => {
      listeners.delete(onOpen);
    };
  }, []);

  if (!payload || !payload.items.length) return null;

  const safeIdx = Math.min(Math.max(0, index), payload.items.length - 1);
  const current = payload.items[safeIdx];
  const close = () => setPayload(null);

  const goViewing = (preferredMode?: "IN_PERSON" | "VIDEO") => {
    const { propertyId, saleEnabled, rentEnabled } = payload;
    close();
    sendAction(
      {
        type: "open_viewing_picker",
        propertyId,
        intent: saleEnabled ? "SALE" : rentEnabled ? "RENT" : "SALE",
        preferredMode,
      },
      { role: "user", content: preferredMode === "VIDEO" ? "预约微信视频实时带看" : "预约看这套房" },
    );
  };

  const goStay = () => {
    const { propertyId } = payload;
    close();
    sendAction({ type: "open_stay_calendar", propertyId, days: 7 }, { role: "user", content: "查看这套房空房日历与算价" });
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={payload.propertyTitle}
      className="fixed inset-0 z-50 flex flex-col bg-black/95 text-white"
    >
      {/* 顶部标题与关闭 */}
      <div className="flex items-center justify-between gap-3 px-4 py-3">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold">{payload.propertyTitle}</p>
          <p className="text-[11px] text-white/70 tabular-nums">
            {safeIdx + 1} / {payload.items.length} · {current.type === "VIDEO" ? "实拍视频" : "房源实拍图"}
          </p>
        </div>
        <button
          type="button"
          onClick={close}
          aria-label="关闭播放器"
          className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full bg-white/15 text-white transition hover:bg-white/25"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      {/* 中央单实例视频或大图视口 */}
      <div className="relative flex flex-1 items-center justify-center overflow-hidden px-3">
        {current.type === "VIDEO" ? (
          <VideoViewport key={current.id} item={current} title={payload.propertyTitle} onFallback={() => setVideoFallback(true)} />
        ) : (
          <RentalImage
            src={current.url || current.posterUrl}
            alt={current.caption || payload.propertyTitle}
            className="max-h-full max-w-full rounded-xl object-contain"
            fallbackClassName="h-64 w-64 rounded-xl"
            iconClassName="h-8 w-8"
          />
        )}

        {payload.items.length > 1 && (
          <>
            <button
              type="button"
              onClick={() => setIndex((i) => (i - 1 + payload.items.length) % payload.items.length)}
              aria-label="上一个媒体"
              className="absolute left-2 flex h-9 w-9 cursor-pointer items-center justify-center rounded-full bg-black/55 text-white hover:bg-black/75"
            >
              <ChevronLeft className="h-5 w-5" />
            </button>
            <button
              type="button"
              onClick={() => setIndex((i) => (i + 1) % payload.items.length)}
              aria-label="下一个媒体"
              className="absolute right-2 flex h-9 w-9 cursor-pointer items-center justify-center rounded-full bg-black/55 text-white hover:bg-black/75"
            >
              <ChevronRight className="h-5 w-5" />
            </button>
          </>
        )}
      </div>

      {/* 字幕说明 + 底部常驻双转化 CTA（看完零跳转直接下单） */}
      <div className="space-y-2.5 border-t border-white/10 bg-zinc-950/90 px-4 py-3">
        {current.caption && current.type === "IMAGE" && (
          <p className="line-clamp-2 text-xs text-white/80">{current.caption}</p>
        )}
        <div className="mx-auto flex max-w-md gap-2">
          <button
            type="button"
            onClick={() => goViewing(current.type === "VIDEO" && videoFallback ? "VIDEO" : undefined)}
            className="flex min-h-11 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-white/25 bg-white/10 text-xs font-semibold text-white transition hover:bg-white/20"
          >
            <Video className="h-4 w-4" />
            预约看房
          </button>
          {payload.rentEnabled && (
            <button
              type="button"
              onClick={goStay}
              className="flex min-h-11 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-teal-600 text-xs font-semibold text-white transition hover:bg-teal-500"
            >
              <Calendar className="h-4 w-4" />
              查空房算价
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

type PlayResponse =
  | { status: "ok"; url: string; expiresAt: string }
  | { status: "fallback"; reason: string; message: string };

type VideoState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ready"; url: string }
  | { kind: "fallback"; message: string };

/**
 * 单个视频视口：默认只展示封面，用户点击播放才向服务端按次申请短时效签名地址（滑动浏览不产生计费与流量）；
 * 超额 / 套餐过期 / CDN 熔断时降级为封面 + 预约微信视频带看。
 */
function VideoViewport({ item, title, onFallback }: { item: RentalMediaItem; title: string; onFallback: () => void }) {
  const [state, setState] = useState<VideoState>({ kind: "idle" });

  const play = async () => {
    setState({ kind: "loading" });
    try {
      const srcParam = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("src") : null;
      const playQs = srcParam ? `?src=${encodeURIComponent(srcParam)}` : "";
      const res = await fetch(`/api/rental/media/${encodeURIComponent(item.id)}/play${playQs}`, { method: "POST" });
      const json = (await res.json().catch(() => null)) as (PlayResponse & { message?: string }) | null;
      if (res.ok && json?.status === "ok") {
        setState({ kind: "ready", url: json.url });
        return;
      }
      setState({ kind: "fallback", message: json?.message || "视频暂不可播放，可直接预约微信视频实时带看" });
    } catch {
      setState({ kind: "fallback", message: "网络不稳定，视频暂不可播放，可直接预约微信视频实时带看" });
    }
    onFallback();
  };

  if (state.kind === "ready") {
    return (
      <video
        src={state.url}
        poster={item.posterUrl}
        controls
        autoPlay
        playsInline
        preload="none"
        onError={() => {
          setState({ kind: "fallback", message: "视频加载失败，可直接预约微信视频实时带看" });
          onFallback();
        }}
        {...({ "webkit-playsinline": "true", "x5-video-player-type": "h5-page" } as Record<string, string>)}
        className="max-h-full max-w-full rounded-xl bg-black"
      />
    );
  }

  const isFallback = state.kind === "fallback";
  return (
    <div className="relative flex w-full max-w-sm flex-col items-center overflow-hidden rounded-2xl border border-white/15 bg-zinc-900">
      <div className="relative aspect-video w-full overflow-hidden">
        <RentalImage
          src={item.posterUrl}
          alt={item.caption || title}
          className="h-full w-full object-cover opacity-80"
          fallbackClassName="h-full w-full opacity-80"
        />
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/45 px-4 text-center">
          {isFallback ? (
            <>
              <span className="flex h-12 w-12 items-center justify-center rounded-full bg-zinc-700/90 text-white shadow-md">
                <Video className="h-5 w-5" />
              </span>
              <p className="mt-2.5 text-xs font-medium text-white/95">{state.message}</p>
            </>
          ) : (
            <button
              type="button"
              onClick={play}
              disabled={state.kind === "loading"}
              aria-label="播放实拍视频"
              className="flex cursor-pointer flex-col items-center disabled:cursor-wait"
            >
              <span className="flex h-12 w-12 items-center justify-center rounded-full bg-teal-600/90 text-white shadow-md">
                <Play className="ml-0.5 h-5 w-5 fill-current" />
              </span>
              <span className="mt-2.5 text-xs font-medium text-white/95">
                {state.kind === "loading" ? "正在加载视频…" : "点击播放实拍视频"}
              </span>
            </button>
          )}
        </div>
      </div>
      {item.caption && (
        <div className="w-full p-3.5 text-left text-xs leading-relaxed text-white/85">
          <span className="mr-1.5 rounded bg-teal-700/80 px-1.5 py-0.5 text-[10px] font-semibold">实拍要点</span>
          {item.caption}
        </div>
      )}
    </div>
  );
}
