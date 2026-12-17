"use client";

import { useState } from "react";
import { Check, ChevronRight, Clock, Pause, Play, Scissors } from "lucide-react";
import type { CardHandlers } from "@/components/cards/types";
import type { HaircutCard as Card, StyleItem } from "../cards";

const FALLBACK_GRADIENTS = [
  "from-teal-800 via-teal-700 to-emerald-900",
  "from-slate-800 via-cyan-900 to-teal-950",
  "from-amber-800 via-stone-700 to-stone-900",
  "from-emerald-900 via-teal-800 to-stone-900",
];

function gradientFor(id: string) {
  const hash = [...id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7);
  return FALLBACK_GRADIENTS[hash % FALLBACK_GRADIENTS.length];
}

/** 发型卡片图片 + 渐变兜底（无裂图） */
export function StyleVisual({ style, compact = false }: { style: StyleItem; compact?: boolean }) {
  const [failed, setFailed] = useState(false);
  return (
    <div className={`absolute inset-0 bg-gradient-to-br ${gradientFor(style.id)}`}>
      <div className="absolute inset-0 flex items-center justify-center">
        <Scissors className={compact ? "h-5 w-5 text-white/80" : "h-11 w-11 text-white/25"} />
      </div>
      {!failed && style.img && (
        // eslint-disable-next-line @next/next/no-img-element -- 图片走 OSS 图片处理，不经过 Next 图片优化
        <img
          src={style.img}
          alt={style.title}
          loading="lazy"
          draggable={false}
          onError={() => setFailed(true)}
          className="absolute inset-0 h-full w-full object-cover transition-transform duration-500 group-hover:scale-105"
        />
      )}
    </div>
  );
}

/** 发型横向无缝轮播卡：顶部标题 + 全部发型入口 + 暂停/继续按钮；悬浮/触摸自动暂停 */
export function StylesCard({ card, h }: { card: Extract<Card, { type: "styles" }>; h: CardHandlers }) {
  const [manualPaused, setManualPaused] = useState(false);
  const [interacting, setInteracting] = useState(false);
  const paused = manualPaused || interacting;
  const durationSec = Math.max(16, card.items.length * 4.5);

  return (
    <div className="w-full max-w-[320px] overflow-hidden rounded-2xl border border-gray-200/80 bg-white shadow-sm">
      {/* 顶部标题栏 + 查看全部 + 暂停/继续 */}
      <div className="flex items-center justify-between gap-2 border-b border-gray-100 px-3.5 py-2.5">
        <span className="shrink-0 whitespace-nowrap text-xs font-bold tracking-tight text-gray-800">精选发型</span>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => h.navigate(card.gender ? `/gallery?g=${card.gender}` : "/gallery")}
            className="inline-flex cursor-pointer items-center gap-0.5 rounded-full bg-teal-50 px-2 py-1 text-[11px] font-medium text-teal-800 transition hover:bg-teal-100"
          >
            全部({card.total})
            <ChevronRight className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={() => setManualPaused((p) => !p)}
            aria-label={manualPaused ? "继续滑动" : "暂停滑动"}
            className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-gray-100 px-2 py-1 text-[11px] font-medium text-gray-600 transition hover:bg-teal-50 hover:text-teal-800"
          >
            {manualPaused ? (
              <>
                <Play className="h-3 w-3 fill-current" />
                继续
              </>
            ) : (
              <>
                <Pause className="h-3 w-3 fill-current" />
                暂停
              </>
            )}
          </button>
        </div>
      </div>

      {/* 横向无缝自动轮播视口 */}
      <div
        className="relative overflow-hidden py-3 select-none"
        onMouseEnter={() => setInteracting(true)}
        onMouseLeave={() => setInteracting(false)}
        onTouchStart={() => setInteracting(true)}
        onTouchEnd={() => setInteracting(false)}
        onTouchCancel={() => setInteracting(false)}
      >
        <div className="pointer-events-none absolute inset-y-0 left-0 z-10 w-4 bg-gradient-to-r from-white to-transparent" />
        <div className="pointer-events-none absolute inset-y-0 right-0 z-10 w-4 bg-gradient-to-l from-white to-transparent" />

        <div
          className="flex w-max"
          style={{
            animation: `marquee-ltr ${durationSec}s linear infinite`,
            animationPlayState: paused ? "paused" : "running",
          }}
        >
          {[0, 1].map((dupIdx) => (
            <div key={dupIdx} className="flex shrink-0 gap-2.5 pr-2.5">
              {card.items.map((s) => (
                <button
                  key={`${dupIdx}-${s.id}`}
                  type="button"
                  disabled={h.busy}
                  onClick={() =>
                    h.sendAction(
                      { type: "pick_style", styleId: s.id },
                      { role: "user", cards: [{ type: "picked_style", style: s }] },
                    )
                  }
                  className="group relative h-[176px] w-[152px] shrink-0 cursor-pointer overflow-hidden rounded-2xl border border-black/5 text-left shadow-xs transition-transform active:scale-[0.97] focus:ring-2 focus:ring-teal-700 focus:outline-none disabled:opacity-60"
                >
                  <StyleVisual style={s} />
                  <div className="pointer-events-none absolute inset-x-0 top-0 h-12 bg-gradient-to-b from-black/45 to-transparent" />
                  <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/80 via-black/25 to-transparent" />

                  {s.tags[0] && (
                    <span className="absolute top-2.5 left-2.5 z-10 rounded-full bg-amber-500/95 px-2 py-0.5 text-[10px] font-semibold text-white shadow-xs">
                      {s.tags[0]}
                    </span>
                  )}
                  {s.durationMin && (
                    <span className="absolute top-2.5 right-2.5 z-10 inline-flex items-center gap-0.5 rounded-full bg-black/50 px-2 py-0.5 text-[10px] font-medium text-white/95 tabular-nums backdrop-blur-xs">
                      <Clock className="h-2.5 w-2.5" />
                      {s.durationMin}分钟
                    </span>
                  )}

                  <div className="absolute inset-x-0 bottom-0 z-10 p-3">
                    <p className="truncate text-[14px] leading-snug font-bold text-white drop-shadow-xs">{s.title}</p>
                    <p className="mt-0.5 text-base leading-none font-bold text-teal-200 tabular-nums">{s.priceText}</p>
                  </div>
                </button>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** 已选款式摘要条（带缩略图、价格、时长，兼顾视觉精致与历史对话完整性） */
export function PickedStyle({ style }: { style: StyleItem }) {
  return (
    <div className="flex w-full max-w-[280px] items-center justify-between gap-3 rounded-2xl border border-gray-200/80 bg-white p-2.5 text-left text-gray-900 shadow-xs">
      <div className="flex min-w-0 items-center gap-2.5">
        <div className="relative h-12 w-12 shrink-0 overflow-hidden rounded-xl border border-gray-100">
          <StyleVisual style={style} compact />
        </div>
        <div className="min-w-0">
          <span className="inline-flex items-center gap-1 rounded-full bg-teal-50 px-1.5 py-0.5 text-[10px] font-medium text-teal-700">
            <Check className="h-2.5 w-2.5 stroke-[2.5]" />
            已选款式
          </span>
          <p className="mt-0.5 truncate text-[14px] font-semibold text-gray-900">{style.title}</p>
        </div>
      </div>
      <div className="shrink-0 pr-1 text-right">
        {style.priceText && <p className="text-[15px] font-bold text-teal-700 tabular-nums">{style.priceText}</p>}
        {style.durationMin && <p className="text-[11px] text-gray-400 tabular-nums">{style.durationMin}分钟</p>}
      </div>
    </div>
  );
}
