"use client";

import { useEffect, useRef, useState } from "react";
import type { Session } from "../api";

type Banner = Session["shop"]["banners"][number];

/** 欢迎区 = 消息流的第一个“块”：轮播 + 简介 + 3 个快捷按钮（走确定性通道，不调用大模型） */
export default function Welcome({ shop, busy, onBanner, onQuick }: { shop: Session["shop"]; busy: boolean; onBanner: (b: Banner) => void; onQuick: (name: "styles" | "book" | "shop") => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [idx, setIdx] = useState(0);
  const n = shop.banners.length;

  useEffect(() => {
    if (n < 2) return;
    const t = setInterval(() => {
      const el = ref.current;
      if (!el) return;
      const next = (Math.round(el.scrollLeft / el.clientWidth) + 1) % n;
      el.scrollTo({ left: next * el.clientWidth, behavior: "smooth" });
    }, 4000);
    return () => clearInterval(t);
  }, [n]);

  return (
    <section className="bg-white pb-4">
      <div ref={ref} onScroll={(e) => setIdx(Math.round(e.currentTarget.scrollLeft / e.currentTarget.clientWidth))} className="no-scrollbar flex snap-x snap-mandatory overflow-x-auto">
        {shop.banners.map((b, i) => (
          <button key={i} onClick={() => onBanner(b)} disabled={busy} className="relative aspect-[16/9] w-full shrink-0 snap-center overflow-hidden bg-gray-800">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={b.img} alt={b.title ?? ""} className="h-full w-full object-cover" />
            {b.title && <span className="absolute bottom-2 left-3 rounded bg-black/40 px-2 py-0.5 text-sm text-white">{b.kind === "style" ? `✂️ ${b.title} · 点我预约` : `🏠 ${b.title}`}</span>}
          </button>
        ))}
      </div>
      {n > 1 && (
        <div className="mt-2 flex justify-center gap-1.5">
          {shop.banners.map((_, i) => (
            <span key={i} className={`h-1.5 rounded-full ${i === idx ? "w-4 bg-amber-600" : "w-1.5 bg-gray-300"}`} />
          ))}
        </div>
      )}
      <p className="mx-4 mt-3 line-clamp-2 text-[15px] text-gray-600">{shop.intro}</p>
      <div className="mx-4 mt-3 grid grid-cols-3 gap-2">
        {(
          [
            ["styles", "✂️ 看发型"],
            ["book", "📅 我要预约"],
            ["shop", "🏠 门店信息"],
          ] as const
        ).map(([name, label]) => (
          <button key={name} disabled={busy} onClick={() => onQuick(name)} className="min-h-11 rounded-xl bg-amber-50 py-2.5 font-medium text-amber-800 active:bg-amber-100 disabled:opacity-60">
            {label}
          </button>
        ))}
      </div>
    </section>
  );
}
