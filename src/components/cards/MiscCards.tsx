"use client";

import type { Card } from "@/lib/cards";
import type { CardHandlers } from "./types";

export function ShopCard({ card }: { card: Extract<Card, { type: "shop" }> }) {
  const s = card.shop;
  // 演示期用高德地图 URI 导航（不依赖 JS-SDK）；接入正式服务号后可换成 wx.openLocation
  const nav = `https://uri.amap.com/marker?position=${s.lng},${s.lat}&name=${encodeURIComponent(s.name)}&src=yintan&coordinate=gaode&callnative=1`;
  return (
    <div className="rounded-xl bg-white p-4 shadow-sm">
      <div className="text-lg font-semibold">💈 {s.name}</div>
      <div className="mt-2 space-y-1 text-[15px] text-gray-600">
        <div>📍 {s.address}</div>
        <div>🕘 {s.hoursText}</div>
        <div>📞 {s.phone}</div>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <a href={nav} className="rounded-lg bg-gray-900 py-2.5 text-center text-white">一键导航</a>
        <a href={`tel:${s.phone}`} className="rounded-lg border border-gray-300 py-2.5 text-center">一键拨号</a>
      </div>
    </div>
  );
}

const LEVEL = { info: "bg-gray-200 text-gray-700", success: "bg-emerald-100 text-emerald-800", warn: "bg-amber-100 text-amber-800" };

/** 系统状态通知：居中灰色条，可带快捷回复 */
export function NoticeCard({ card, h }: { card: Extract<Card, { type: "notice" }>; h: CardHandlers }) {
  return (
    <div className="flex flex-col items-center gap-2">
      <div className={`max-w-[90%] rounded-lg px-3 py-1.5 text-center text-[15px] ${LEVEL[card.level]}`}>{card.text}</div>
      {card.replies?.length ? (
        <div className="flex flex-wrap justify-center gap-2">
          {card.replies.map((r) => (
            <button key={r} disabled={h.busy} onClick={() => h.onReply(r)} className="rounded-full border border-amber-600 px-3 py-1 text-sm text-amber-700 disabled:opacity-50">
              {r}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
