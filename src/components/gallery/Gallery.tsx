"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import type { StyleItem } from "@/scenes/cards";
import { api } from "../api";
import { PICK_EVENT, PICK_STORAGE } from "../pick";

const TABS = [
  ["all", "全部"],
  ["male", "男士"],
  ["female", "女士"],
] as const;

/** 页面 2：发型图库。只为对话服务：分类浏览 → 放大 → 对比 → 选中带回对话 */
export default function Gallery({ mode }: { mode: "overlay" | "page" }) {
  const router = useRouter();
  const params = useSearchParams();
  const initial = params.get("g");
  const [tab, setTab] = useState<string>(initial === "male" || initial === "female" ? initial : "all");
  const [items, setItems] = useState<StyleItem[] | null>(null);
  const [viewing, setViewing] = useState<number | null>(null);
  const [compare, setCompare] = useState<string[]>([]);
  const [comparing, setComparing] = useState(false);

  useEffect(() => {
    let alive = true;
    api<{ items: StyleItem[] }>(`/api/styles?g=${tab}`).then((r) => alive && setItems(r.items));
    return () => {
      alive = false;
    };
  }, [tab]);

  // 全屏层打开时锁定底层对话滚动
  useEffect(() => {
    if (mode !== "overlay") return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, [mode]);

  const close = () => (mode === "overlay" ? router.back() : router.replace("/"));

  function choose(style: StyleItem) {
    sessionStorage.setItem(PICK_STORAGE, JSON.stringify(style));
    if (mode === "overlay") {
      router.back();
      // 等全屏层关闭后再通知对话页，避免对话页在隐藏状态下处理
      setTimeout(() => window.dispatchEvent(new Event(PICK_EVENT)), 50);
    } else {
      router.replace("/");
    }
  }

  const toggleCompare = (id: string) => setCompare((c) => (c.includes(id) ? c.filter((x) => x !== id) : c.length >= 2 ? [c[1], id] : [...c, id]));
  const compared = (items ?? []).filter((s) => compare.includes(s.id));

  return (
    <div className="mx-auto min-h-dvh max-w-lg bg-white pb-24">
      <header className="sticky top-0 z-10 bg-white/95 backdrop-blur">
        <div className="flex items-center justify-between px-4 py-3">
          <button onClick={close} className="text-[15px] text-gray-600">
            ‹ 返回对话
          </button>
          <div className="font-semibold">发型图库</div>
          <span className="w-16" />
        </div>
        <div className="mx-4 mb-2 grid grid-cols-3 rounded-lg bg-gray-100 p-1">
          {TABS.map(([k, label]) => (
            <button key={k} onClick={() => setTab(k)} className={`rounded-md py-1.5 text-[15px] ${tab === k ? "bg-white font-semibold shadow-sm" : "text-gray-500"}`}>
              {label}
            </button>
          ))}
        </div>
      </header>

      {!items ? (
        <div className="py-20 text-center text-gray-400">加载中…</div>
      ) : (
        <div className="grid grid-cols-2 gap-3 px-4">
          {items.map((s, i) => (
            <div key={s.id} className="relative overflow-hidden rounded-xl bg-gray-50 shadow-sm">
              <button onClick={() => setViewing(i)} className="block w-full text-left">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={s.img} alt={s.title} loading="lazy" className="aspect-[3/4] w-full bg-gray-200 object-cover" />
                <div className="p-2">
                  <div className="truncate font-semibold">{s.title}</div>
                  <div className="text-sm text-amber-700">{s.priceText}</div>
                </div>
              </button>
              <label className="absolute right-2 top-2 flex items-center gap-1 rounded-full bg-black/50 px-2 py-0.5 text-xs text-white">
                <input type="checkbox" checked={compare.includes(s.id)} onChange={() => toggleCompare(s.id)} />
                对比
              </label>
            </div>
          ))}
        </div>
      )}

      {compare.length > 0 && !comparing && (
        <div className="safe-bottom fixed inset-x-0 bottom-0 z-20 mx-auto flex max-w-lg items-center justify-between border-t bg-white px-4 pt-2">
          <button onClick={() => setCompare([])} className="text-sm text-gray-500">
            清空
          </button>
          <button disabled={compare.length < 2} onClick={() => setComparing(true)} className="rounded-full bg-gray-900 px-5 py-2 text-white disabled:bg-gray-300">
            对比（{compare.length}/2）
          </button>
        </div>
      )}

      {viewing !== null && items && <Lightbox items={items} index={viewing} onIndex={setViewing} onClose={() => setViewing(null)} onChoose={choose} />}

      {comparing && (
        <div className="fixed inset-0 z-30 overflow-y-auto bg-white">
          <div className="mx-auto max-w-lg">
            <div className="flex items-center justify-between px-4 py-3">
              <button onClick={() => setComparing(false)} className="text-gray-600">
                ‹ 返回
              </button>
              <div className="font-semibold">双款对比</div>
              <span className="w-10" />
            </div>
            <div className="grid grid-cols-2 gap-2 px-2">
              {compared.map((s) => (
                <div key={s.id} className="flex flex-col">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={s.img.replace("w_400", "w_750").replace("w=400", "w=750")} alt={s.title} className="aspect-[3/4] w-full rounded-lg object-cover" />
                  <div className="mt-2 font-semibold">{s.title}</div>
                  <div className="text-sm text-amber-700">{s.priceText}</div>
                  <div className="mt-1 flex-1 text-sm text-gray-500">{s.description}</div>
                  <button onClick={() => choose(s)} className="mt-2 rounded-lg bg-amber-600 py-2.5 text-white">
                    选这款
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** 简易灯箱：左右滑动切换、点击关闭；底部固定【选这款，带回对话】 */
function Lightbox({ items, index, onIndex, onClose, onChoose }: { items: StyleItem[]; index: number; onIndex: (i: number) => void; onClose: () => void; onChoose: (s: StyleItem) => void }) {
  const s = items[index];
  const startX = useRef<number | null>(null);
  const go = (d: number) => onIndex((index + d + items.length) % items.length);
  return (
    <div
      className="fixed inset-0 z-40 flex flex-col bg-black"
      onTouchStart={(e) => (startX.current = e.touches[0].clientX)}
      onTouchEnd={(e) => {
        if (startX.current === null) return;
        const dx = e.changedTouches[0].clientX - startX.current;
        if (Math.abs(dx) > 50) go(dx < 0 ? 1 : -1);
        startX.current = null;
      }}
    >
      <div className="flex items-center justify-between px-4 py-3 text-white">
        <button onClick={onClose}>✕ 关闭</button>
        <span className="text-sm text-white/70">
          {index + 1} / {items.length}
        </span>
      </div>
      <div className="relative flex flex-1 items-center justify-center overflow-hidden">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={s.img.replace("w_400", "w_1080").replace("w=400", "w=1080")} alt={s.title} className="max-h-full max-w-full object-contain" />
        <button onClick={() => go(-1)} className="absolute left-2 top-1/2 -translate-y-1/2 rounded-full bg-white/20 px-3 py-2 text-2xl text-white" aria-label="上一张">
          ‹
        </button>
        <button onClick={() => go(1)} className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full bg-white/20 px-3 py-2 text-2xl text-white" aria-label="下一张">
          ›
        </button>
      </div>
      <div className="safe-bottom px-4 pt-3 text-white">
        <div className="text-lg font-semibold">{s.title}</div>
        <div className="text-sm text-white/70">
          {s.priceText} · {s.description}
        </div>
        <button onClick={() => onChoose(s)} className="mt-3 w-full rounded-xl bg-amber-600 py-3 font-semibold">
          ✂️ 选这款，带回对话
        </button>
      </div>
    </div>
  );
}
