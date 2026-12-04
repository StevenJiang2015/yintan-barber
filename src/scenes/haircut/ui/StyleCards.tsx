"use client";

import type { CardHandlers } from "@/components/cards/types";
import type { HaircutCard as Card, StyleItem } from "../cards";

/** 发型卡片组：横滑 3 款 + “查看全部”；点卡片 = 选中 */
export function StylesCard({ card, h }: { card: Extract<Card, { type: "styles" }>; h: CardHandlers }) {
  return (
    <div className="no-scrollbar -mx-4 flex snap-x scroll-px-4 gap-3 overflow-x-auto px-4 pb-1">
      {card.items.map((s) => (
        <button key={s.id} onClick={() => h.onPick(s)} disabled={h.busy} className="w-36 shrink-0 snap-start overflow-hidden rounded-xl bg-white text-left shadow-sm active:scale-95 disabled:opacity-60">
          {/* eslint-disable-next-line @next/next/no-img-element -- 图片走 OSS 图片处理，不经过 Next 图片优化 */}
          <img src={s.img} alt={s.title} loading="lazy" className="aspect-[3/4] w-full bg-gray-200 object-cover" />
          <div className="p-2">
            <div className="truncate text-[15px] font-semibold">{s.title}</div>
            <div className="text-sm text-amber-700">{s.priceText}</div>
          </div>
        </button>
      ))}
      <button onClick={() => h.openGallery(card.gender)} className="flex w-24 shrink-0 snap-start flex-col items-center justify-center rounded-xl bg-white text-gray-600 shadow-sm active:scale-95">
        <span className="text-2xl">🖼️</span>
        <span className="mt-1 text-sm">查看全部</span>
        <span className="text-xs text-gray-400">{card.total} 款 ›</span>
      </button>
    </div>
  );
}

/** 已选款式气泡（用户侧）：可见的精简确认，对话记录完整 */
export function PickedStyle({ style }: { style: StyleItem }) {
  return (
    <div className="flex items-center gap-2">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={style.img} alt="" className="h-10 w-8 rounded object-cover" />
      <span>✂️ 已选：{style.title}</span>
    </div>
  );
}
