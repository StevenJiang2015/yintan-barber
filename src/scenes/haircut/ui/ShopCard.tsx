"use client";

import type { HaircutCard } from "../cards";

export function ShopCard({ card }: { card: Extract<HaircutCard, { type: "shop" }> }) {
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
