"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Check, ChevronLeft, ChevronRight, Clock, Scissors, X } from "lucide-react";
import type { StyleItem } from "@/scenes/cards";
import { StyleVisual } from "@/scenes/haircut/ui/StyleCards";
import { api } from "../api";
import { PICK_EVENT, PICK_STORAGE } from "../pick";

const TABS = [
  ["all", "全部"],
  ["male", "男士"],
  ["female", "女士"],
] as const;

/** 页面 2：发型图库（风格与首页一致）。只为对话服务：分类浏览 → 放大 → 对比 → 选中带回对话 */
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
    <div className="min-h-dvh bg-[#EFECE6] text-[#1F2937]">
      <div className="mx-auto min-h-dvh max-w-md bg-[#FAF8F5] pb-24 shadow-[0_0_40px_rgba(0,0,0,0.06)]">
        {/* 顶部吸顶栏（与首页风格统一） */}
        <header className="sticky top-0 z-20 border-b border-gray-200/80 bg-white/95 backdrop-blur-md">
          <div className="flex items-center justify-between px-3.5 py-3">
            <button
              type="button"
              onClick={close}
              className="inline-flex cursor-pointer items-center gap-0.5 rounded-full border border-gray-200 bg-gray-50 px-2.5 py-1.5 text-xs font-medium text-gray-700 transition hover:border-teal-200 hover:bg-teal-50 hover:text-teal-700"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              返回对话
            </button>
            <div className="flex items-center gap-1.5">
              <span className="flex h-6 w-6 items-center justify-center rounded-md bg-teal-700 text-white">
                <Scissors className="h-3.5 w-3.5" />
              </span>
              <span className="text-[15px] font-bold tracking-tight text-gray-900">精选发型图库</span>
            </div>
            <span className="w-[78px] text-right text-xs text-gray-400 tabular-nums">
              {items ? `${items.length} 款` : ""}
            </span>
          </div>

          <div className="mx-3.5 mb-2.5 grid grid-cols-3 rounded-xl bg-[#FAF8F5] p-1 border border-gray-200/70">
            {TABS.map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setTab(k)}
                className={`cursor-pointer rounded-lg py-1.5 text-xs font-semibold transition ${
                  tab === k ? "bg-teal-700 text-white shadow-2xs" : "text-gray-600 hover:text-gray-900"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </header>

        {!items ? (
          <div className="py-20 text-center text-sm text-gray-400">加载中…</div>
        ) : (
          <div className="grid grid-cols-2 gap-3 px-3.5 pt-3.5">
            {items.map((s, i) => {
              const checked = compare.includes(s.id);
              return (
                <div
                  key={s.id}
                  className="group relative isolate aspect-[3/4] overflow-hidden rounded-2xl border border-black/5 bg-gray-900 shadow-xs"
                >
                  <button type="button" onClick={() => setViewing(i)} className="block h-full w-full cursor-pointer text-left">
                    <StyleVisual style={s} />
                    <div className="pointer-events-none absolute inset-x-0 top-0 h-12 bg-gradient-to-b from-black/45 to-transparent" />
                    <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/85 via-black/25 to-transparent" />

                    {s.tags[0] && (
                      <span className="absolute top-2.5 left-2.5 z-10 rounded-full bg-amber-500/95 px-2 py-0.5 text-[10px] font-semibold text-white shadow-xs">
                        {s.tags[0]}
                      </span>
                    )}

                    <div className="absolute inset-x-0 bottom-0 z-10 p-3">
                      <p className="truncate text-[14px] leading-snug font-bold text-white drop-shadow-xs">{s.title}</p>
                      <div className="mt-1 flex items-center justify-between gap-1">
                        <span className="text-[15px] leading-none font-bold text-teal-200 tabular-nums">{s.priceText}</span>
                        {s.durationMin && (
                          <span className="inline-flex items-center gap-0.5 text-[10px] text-white/80 tabular-nums">
                            <Clock className="h-2.5 w-2.5" />
                            {s.durationMin}分钟
                          </span>
                        )}
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => toggleCompare(s.id)}
                    aria-label={checked ? "取消对比" : "加入对比"}
                    className={`absolute top-2.5 right-2.5 z-20 inline-flex cursor-pointer items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold backdrop-blur-xs transition ${
                      checked ? "bg-teal-600 text-white shadow-xs" : "bg-black/45 text-white/95 hover:bg-black/65"
                    }`}
                  >
                    {checked && <Check className="h-2.5 w-2.5 stroke-[3]" />}
                    对比
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {/* 底部对比浮条 */}
        {compare.length > 0 && !comparing && (
          <div className="safe-bottom fixed inset-x-0 bottom-0 z-20 mx-auto flex max-w-md items-center justify-between border-t border-gray-200/80 bg-white/95 px-4 pt-2.5 backdrop-blur-md">
            <button type="button" onClick={() => setCompare([])} className="cursor-pointer text-xs font-medium text-gray-500 hover:text-gray-800">
              清空选择
            </button>
            <button
              type="button"
              disabled={compare.length < 2}
              onClick={() => setComparing(true)}
              className="min-h-10 cursor-pointer rounded-xl bg-teal-700 px-5 text-xs font-semibold text-white shadow-xs transition hover:bg-teal-800 disabled:cursor-not-allowed disabled:bg-gray-200 disabled:text-gray-400"
            >
              开始对比（{compare.length}/2）
            </button>
          </div>
        )}

        {viewing !== null && items && <Lightbox items={items} index={viewing} onIndex={setViewing} onClose={() => setViewing(null)} onChoose={choose} />}

        {/* 双款对比全屏层 */}
        {comparing && (
          <div className="fixed inset-0 z-30 overflow-y-auto bg-[#EFECE6]">
            <div className="mx-auto min-h-dvh max-w-md bg-[#FAF8F5] pb-8 shadow-[0_0_40px_rgba(0,0,0,0.06)]">
              <div className="sticky top-0 z-10 flex items-center justify-between border-b border-gray-200/80 bg-white/95 px-3.5 py-3 backdrop-blur-md">
                <button
                  type="button"
                  onClick={() => setComparing(false)}
                  className="inline-flex cursor-pointer items-center gap-0.5 rounded-full border border-gray-200 bg-gray-50 px-2.5 py-1.5 text-xs font-medium text-gray-700"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  返回图库
                </button>
                <div className="text-[15px] font-bold text-gray-900">双款对比</div>
                <span className="w-16" />
              </div>
              <div className="grid grid-cols-2 gap-3 px-3.5 pt-4">
                {compared.map((s) => (
                  <div key={s.id} className="flex flex-col overflow-hidden rounded-2xl border border-gray-200/80 bg-white shadow-xs">
                    <div className="relative aspect-[3/4] w-full overflow-hidden">
                      <StyleVisual style={{ ...s, img: s.img.replace("w_400", "w_750").replace("w=400", "w=750") }} />
                      {s.durationMin && (
                        <span className="absolute top-2 right-2 inline-flex items-center gap-0.5 rounded-full bg-black/50 px-2 py-0.5 text-[10px] text-white backdrop-blur-xs">
                          <Clock className="h-2.5 w-2.5" />
                          {s.durationMin}分钟
                        </span>
                      )}
                    </div>
                    <div className="flex flex-1 flex-col p-3">
                      <div className="text-[14px] font-bold text-gray-900">{s.title}</div>
                      <div className="mt-0.5 text-sm font-bold text-teal-700 tabular-nums">{s.priceText}</div>
                      <div className="mt-1.5 flex-1 text-xs leading-relaxed text-gray-500">{s.description}</div>
                      <button
                        type="button"
                        onClick={() => choose(s)}
                        className="mt-3 min-h-10 cursor-pointer rounded-xl bg-teal-700 text-xs font-semibold text-white shadow-xs transition hover:bg-teal-800 active:scale-[0.98]"
                      >
                        选这款
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/** 简易灯箱：左右滑动切换、点击关闭；底部固定【选这款，带回对话】 */
function Lightbox({
  items,
  index,
  onIndex,
  onClose,
  onChoose,
}: {
  items: StyleItem[];
  index: number;
  onIndex: (i: number) => void;
  onClose: () => void;
  onChoose: (s: StyleItem) => void;
}) {
  const s = items[index];
  const startX = useRef<number | null>(null);
  const go = (d: number) => onIndex((index + d + items.length) % items.length);
  return (
    <div
      className="fixed inset-0 z-40 flex flex-col bg-black/95"
      onTouchStart={(e) => (startX.current = e.touches[0].clientX)}
      onTouchEnd={(e) => {
        if (startX.current === null) return;
        const dx = e.changedTouches[0].clientX - startX.current;
        if (Math.abs(dx) > 50) go(dx < 0 ? 1 : -1);
        startX.current = null;
      }}
    >
      <div className="mx-auto flex w-full max-w-md items-center justify-between px-4 py-3 text-white">
        <button type="button" onClick={onClose} className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-white/10 px-3 py-1.5 text-xs font-medium">
          <X className="h-3.5 w-3.5" />
          关闭
        </button>
        <span className="text-xs text-white/70 tabular-nums">
          {index + 1} / {items.length}
        </span>
      </div>
      <div className="relative mx-auto flex w-full max-w-md flex-1 items-center justify-center overflow-hidden px-4">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={s.img.replace("w_400", "w_1080").replace("w=400", "w=1080")}
          alt={s.title}
          className="max-h-full max-w-full rounded-2xl object-contain"
        />
        <button
          type="button"
          onClick={() => go(-1)}
          className="absolute left-3 top-1/2 flex h-10 w-10 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full bg-white/15 text-white backdrop-blur-xs hover:bg-white/25"
          aria-label="上一张"
        >
          <ChevronLeft className="h-5 w-5" />
        </button>
        <button
          type="button"
          onClick={() => go(1)}
          className="absolute right-3 top-1/2 flex h-10 w-10 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full bg-white/15 text-white backdrop-blur-xs hover:bg-white/25"
          aria-label="下一张"
        >
          <ChevronRight className="h-5 w-5" />
        </button>
      </div>
      <div className="safe-bottom mx-auto w-full max-w-md px-4 pt-3 text-white">
        <div className="flex items-baseline justify-between gap-2">
          <div className="text-lg font-bold">{s.title}</div>
          <div className="text-base font-bold text-teal-300 tabular-nums">{s.priceText}</div>
        </div>
        <div className="mt-1 text-xs text-white/75">
          {s.durationMin ? `约 ${s.durationMin} 分钟 · ` : ""}
          {s.description}
        </div>
        <button
          type="button"
          onClick={() => onChoose(s)}
          className="mt-3 flex min-h-11 w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-teal-600 text-sm font-semibold text-white shadow-xs transition hover:bg-teal-700 active:scale-[0.98]"
        >
          <Scissors className="h-4 w-4" />
          选这款，带回对话
        </button>
      </div>
    </div>
  );
}
