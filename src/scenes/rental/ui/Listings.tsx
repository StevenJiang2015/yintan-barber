"use client";

import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Check, ChevronLeft, Flame, Home, Play, Sparkles, Video, Waves } from "lucide-react";
import { api, ApiError } from "@/components/api";
import type { PropertySummary, RentalListingsResponse } from "../cards";
import {
  buildRentalQuery,
  RENTAL_COMPARE_EVENT,
  RENTAL_COMPARE_STORAGE,
  RENTAL_VIEW_STORAGE,
  type PendingRentalCompare,
  type PendingRentalView,
} from "./compare-pick";
import { RentalImage } from "./RentalImage";

const INTENT_TABS = [
  ["SALE", "买卖看房"],
  ["RENT", "按天租房"],
  ["ALL", "全部"],
] as const;

type IntentTab = (typeof INTENT_TABS)[number][0];

function formatDur(sec?: number) {
  if (!sec || sec <= 0) return "实拍";
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
}

/** 房源库与勾选对比页：支持 Intercepting Overlay 与独立页直达，严禁列表渲染 <video> */
export default function Listings({ mode }: { mode: "overlay" | "page" }) {
  const params = useSearchParams();
  // 按 URL 参数重挂载内层状态，确保 Next.js @overlay 复用或再次 router.push 时严格按新参数筛选
  return <ListingsInner key={params.toString()} mode={mode} params={params} />;
}

function ListingsInner({
  mode,
  params,
}: {
  mode: "overlay" | "page";
  params: ReturnType<typeof useSearchParams>;
}) {
  const router = useRouter();
  const city = params.get("city");
  const p = params.get("p");
  const urlMode = params.get("mode");
  const urlIntent = (params.get("intent") ?? "").toUpperCase();
  const initialCommunityId = params.get("communityId")?.trim() || "";
  const qs = buildRentalQuery({ city, p, mode: urlMode });

  const initialIntent: IntentTab =
    urlIntent === "SALE" || urlIntent === "RENT" || urlIntent === "ALL"
      ? urlIntent
      : urlMode === "rent"
        ? "RENT"
        : "SALE";

  const [intent, setIntent] = useState<IntentTab>(initialIntent);
  const [districtId, setDistrictId] = useState<string>("");
  const [communityId, setCommunityId] = useState<string>(initialCommunityId);
  const [hasVideo, setHasVideo] = useState<boolean>(false);
  const [data, setData] = useState<RentalListingsResponse | null>(null);
  const [loadedKey, setLoadedKey] = useState<string>("");
  const [error, setError] = useState<string>("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [limitHint, setLimitHint] = useState<string>("");

  const queryString = (() => {
    const sp = new URLSearchParams();
    if (city) sp.set("city", city);
    if (p) sp.set("p", p);
    if (urlMode === "buy" || urlMode === "rent") sp.set("mode", urlMode);
    sp.set("intent", intent);
    if (districtId) sp.set("districtId", districtId);
    if (communityId) sp.set("communityId", communityId);
    if (hasVideo) sp.set("hasVideo", "1");
    return sp.toString();
  })();

  const visibleCommunities = (data?.communities ?? []).filter((c) => !districtId || c.districtId === districtId);

  function selectDistrict(nextDistrictId: string) {
    setDistrictId(nextDistrictId);
    if (nextDistrictId && communityId) {
      const stillMatches = (data?.communities ?? []).some(
        (c) => c.id === communityId && c.districtId === nextDistrictId,
      );
      if (!stillMatches) setCommunityId("");
    }
  }

  const loading = loadedKey !== queryString;

  // 全屏层打开时锁定底层对话页滚动
  useEffect(() => {
    if (mode !== "overlay") return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, [mode]);

  useEffect(() => {
    let alive = true;
    api<RentalListingsResponse>(`/api/rental/listings?${queryString}`)
      .then((res) => {
        if (!alive) return;
        // 切换租售意图后若原选中小区在新 Tab 下无在架房源，自动回退全部小区避免误入空态
        if (communityId && !res.communities.some((c) => c.id === communityId)) {
          setCommunityId("");
        }
        setData(res);
        setError("");
        setLoadedKey(queryString);
      })
      .catch((e) => {
        if (!alive) return;
        setError(e instanceof ApiError ? e.message : "房源加载失败，请重试");
        setLoadedKey(queryString);
      });

    return () => {
      alive = false;
    };
  }, [queryString, communityId]);

  const close = () => {
    if (mode === "overlay") {
      router.back();
    } else {
      router.replace(`/rental${qs}`);
    }
  };

  function toggleSelect(id: string) {
    setLimitHint("");
    setSelectedIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= 3) {
        setLimitHint("最多同时选择 3 套房源进行 AI 对比");
        return prev;
      }
      return [...prev, id];
    });
  }

  function openDetailInChat(item: PropertySummary) {
    const payload: PendingRentalView = { propertyId: item.id, title: item.title };
    sessionStorage.setItem(RENTAL_VIEW_STORAGE, JSON.stringify(payload));
    if (mode === "overlay") {
      router.back();
      setTimeout(() => window.dispatchEvent(new Event(RENTAL_COMPARE_EVENT)), 50);
    } else {
      router.push(`/rental${qs}`);
    }
  }

  function submitCompare() {
    if (selectedIds.length < 2) return;
    const picked = (data?.items ?? []).filter((x) => selectedIds.includes(x.id));
    let effectiveIntent: "SALE" | "RENT" | undefined;
    if (intent === "SALE" || intent === "RENT") {
      effectiveIntent = intent;
    } else if (picked.length > 0 && picked.every((x) => x.saleEnabled && !x.rentEnabled)) {
      effectiveIntent = "SALE";
    } else {
      effectiveIntent = "RENT";
    }

    const payload: PendingRentalCompare = {
      propertyIds: selectedIds,
      intent: effectiveIntent,
      stayDays: effectiveIntent === "RENT" ? 30 : undefined,
    };
    sessionStorage.setItem(RENTAL_COMPARE_STORAGE, JSON.stringify(payload));
    if (mode === "overlay") {
      router.back();
      setTimeout(() => window.dispatchEvent(new Event(RENTAL_COMPARE_EVENT)), 50);
    } else {
      router.push(`/rental${qs}`);
    }
  }

  const title = data?.scopeProvider
    ? `${data.scopeProvider.name} · 房源库`
    : `${data?.city.name ?? "城市"} · 核实房源库`;

  return (
    <div className="min-h-dvh bg-[#EFECE6] text-[#1F2937]">
      <div className="mx-auto min-h-dvh max-w-md bg-[#FAF8F5] pb-28 shadow-[0_0_40px_rgba(0,0,0,0.06)]">
        {/* 顶部吸顶栏 + 0-Token 筛选器 */}
        <header className="sticky top-0 z-20 border-b border-gray-200/80 bg-white/95 backdrop-blur-md">
          <div className="flex items-center justify-between gap-2 px-3.5 py-3">
            <button
              type="button"
              onClick={close}
              className="inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded-full border border-gray-200 bg-gray-50 px-2.5 py-1.5 text-xs font-medium text-gray-700 transition hover:border-teal-200 hover:bg-teal-50 hover:text-teal-700"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              返回对话
            </button>
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-teal-700 text-white">
                <Home className="h-3.5 w-3.5" />
              </span>
              <span className="truncate text-[14px] font-bold tracking-tight text-gray-900">{title}</span>
            </div>
            <span className="w-12 shrink-0 text-right text-xs text-gray-400 tabular-nums">
              {data ? `${data.total} 套` : ""}
            </span>
          </div>

          {/* 意图切换：全部 / 买卖看房 / 按天租房 */}
          <div className="mx-3.5 mb-2 grid grid-cols-3 rounded-xl border border-gray-200/70 bg-[#FAF8F5] p-1">
            {INTENT_TABS.map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setIntent(k)}
                className={`cursor-pointer rounded-lg py-1.5 text-xs font-semibold transition ${
                  intent === k ? "bg-teal-700 text-white shadow-2xs" : "text-gray-600 hover:text-gray-900"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {/* 片区筛选 + 仅看有实拍视频 */}
          <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto px-3.5 pb-2.5">
            <button
              type="button"
              onClick={() => setHasVideo((v) => !v)}
              className={`inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                hasVideo
                  ? "border-teal-600 bg-teal-50 text-teal-800"
                  : "border-gray-200 bg-white text-gray-600 hover:border-teal-200"
              }`}
            >
              <Video className="h-3 w-3" />
              有实拍视频
            </button>
            <span className="h-3.5 w-px shrink-0 bg-gray-200" />
            <button
              type="button"
              onClick={() => selectDistrict("")}
              className={`shrink-0 cursor-pointer rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                districtId === ""
                  ? "border-gray-900 bg-gray-900 text-white"
                  : "border-gray-200 bg-white text-gray-600 hover:border-gray-300"
              }`}
            >
              全部片区
            </button>
            {(data?.districts ?? []).map((d) => (
              <button
                key={d.id}
                type="button"
                onClick={() => selectDistrict(d.id)}
                className={`shrink-0 cursor-pointer rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                  districtId === d.id
                    ? "border-gray-900 bg-gray-900 text-white"
                    : "border-gray-200 bg-white text-gray-600 hover:border-gray-300"
                }`}
              >
                {d.name}
              </button>
            ))}
          </div>

          {/* 小区筛选条（仅展示当前作用域有在架房源的小区，随片区联动） */}
          {visibleCommunities.length > 0 && (
            <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto border-t border-gray-100 px-3.5 py-2">
              <button
                type="button"
                onClick={() => setCommunityId("")}
                className={`shrink-0 cursor-pointer rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition ${
                  communityId === ""
                    ? "border-teal-700 bg-teal-700 text-white"
                    : "border-gray-200 bg-white text-gray-600 hover:border-teal-200"
                }`}
              >
                全部小区
              </button>
              {visibleCommunities.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setCommunityId(c.id)}
                  className={`shrink-0 cursor-pointer rounded-full border px-2.5 py-0.5 text-[11px] font-medium tabular-nums transition ${
                    communityId === c.id
                      ? "border-teal-700 bg-teal-700 text-white"
                      : "border-gray-200 bg-white text-gray-600 hover:border-teal-200"
                  }`}
                >
                  {c.name} ({c.count})
                </button>
              ))}
            </div>
          )}
        </header>

        {/* 提示栏 */}
        <div className="px-3.5 pt-2.5 text-[11px] text-gray-500">
          勾选 2–3 套心仪房源，一键带回对话由 AI 逐项对比；点房源卡片可直达详情。
        </div>

        {limitHint && (
          <div className="mx-3.5 mt-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
            {limitHint}
          </div>
        )}

        {error && (
          <div className="mx-3.5 mt-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-700">
            {error}
          </div>
        )}

        {loading && !data ? (
          <div className="py-20 text-center text-sm text-gray-400">加载房源中…</div>
        ) : data && data.items.length === 0 ? (
          <div className="mx-3.5 mt-6 rounded-2xl border border-dashed border-gray-200 bg-white p-8 text-center">
            <p className="text-sm font-medium text-gray-700">当前筛选条件下暂无房源</p>
            <p className="mt-1 text-xs text-gray-400">试试切换片区或放宽“有实拍视频”条件</p>
            <button
              type="button"
              onClick={() => {
                setIntent("ALL");
                setDistrictId("");
                setCommunityId("");
                setHasVideo(false);
              }}
              className="mt-3 cursor-pointer rounded-full bg-teal-700 px-4 py-1.5 text-xs font-semibold text-white hover:bg-teal-800"
            >
              重置筛选
            </button>
          </div>
        ) : (
          <div className="space-y-3 px-3.5 pt-3">
            {(data?.items ?? []).map((item) => {
              const checked = selectedIds.includes(item.id);
              return (
                <article
                  key={item.id}
                  className={`relative overflow-hidden rounded-2xl border bg-white shadow-2xs transition ${
                    checked ? "border-teal-600 ring-2 ring-teal-500/20" : "border-gray-200/80"
                  }`}
                >
                  {/* 右上角勾选对比按钮 */}
                  <button
                    type="button"
                    onClick={() => toggleSelect(item.id)}
                    aria-pressed={checked}
                    className={`absolute top-2.5 right-2.5 z-10 inline-flex cursor-pointer items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold backdrop-blur-xs transition ${
                      checked
                        ? "bg-teal-600 text-white shadow-xs"
                        : "bg-black/55 text-white hover:bg-black/75"
                    }`}
                  >
                    {checked && <Check className="h-3 w-3 stroke-[3]" />}
                    {checked ? "已选对比" : "+ 对比"}
                  </button>

                  {/* 封面（仅静态 WebP 封面 + 时长角标，严禁 <video>） */}
                  <button
                    type="button"
                    onClick={() => openDetailInChat(item)}
                    className="block w-full cursor-pointer text-left"
                  >
                    <div className="relative h-40 w-full overflow-hidden bg-slate-800">
                      <RentalImage
                        src={item.coverUrl}
                        alt={item.title}
                        loading="lazy"
                        className="h-full w-full object-cover"
                        fallbackClassName="h-full w-full"
                      />
                      <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/70 via-transparent to-black/25" />
                      {item.hasVideo && (
                        <span className="absolute top-2.5 left-2.5 inline-flex items-center gap-1 rounded-full bg-black/65 px-2 py-0.5 text-[10px] font-semibold text-white backdrop-blur-xs">
                          <Play className="h-2.5 w-2.5 fill-current" />
                          {formatDur(item.videoDurationSec)}
                        </span>
                      )}
                      <div className="absolute inset-x-3 bottom-2.5">
                        <div className="flex items-center gap-1.5 text-[11px] text-white/90">
                          <span className="rounded bg-white/20 px-1.5 py-0.5 backdrop-blur-xs">
                            {item.districtName}·{item.communityName}
                          </span>
                          <span className="truncate opacity-85">{item.providerName}</span>
                        </div>
                        <h2 className="mt-1 truncate text-[15px] font-bold text-white drop-shadow-xs">
                          {item.title}
                        </h2>
                      </div>
                    </div>

                    {/* 参数 + 双价区块 */}
                    <div className="p-3">
                      <div className="flex flex-wrap gap-1 text-[10px]">
                        <span className="rounded bg-gray-100 px-1.5 py-0.5 font-medium text-gray-700">
                          {item.layout} · {item.areaSqm}㎡
                        </span>
                        {item.orientation && (
                          <span className="rounded bg-gray-100 px-1.5 py-0.5 text-gray-600">{item.orientation}</span>
                        )}
                        {item.hasCentralHeating && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-amber-50 px-1.5 py-0.5 font-medium text-amber-800">
                            <Flame className="h-2.5 w-2.5" />
                            集中供暖
                          </span>
                        )}
                        {item.hasElevator && (
                          <span className="rounded bg-teal-50 px-1.5 py-0.5 font-medium text-teal-800">电梯</span>
                        )}
                        {item.seaView && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-sky-50 px-1.5 py-0.5 font-medium text-sky-800">
                            <Waves className="h-2.5 w-2.5" />
                            看海
                          </span>
                        )}
                      </div>

                      <div className="mt-2.5 flex flex-wrap items-baseline justify-between gap-2 rounded-xl bg-[#FAF8F5] px-2.5 py-2">
                        {item.saleEnabled && item.salePriceText && (
                          <div>
                            <span className="mr-1 text-[10px] text-gray-500">售</span>
                            <span className="text-[15px] font-bold text-teal-800 tabular-nums">
                              {item.salePriceText}
                            </span>
                            {item.saleUnitPriceText && (
                              <span className="ml-1 text-[10px] text-gray-400 tabular-nums">
                                {item.saleUnitPriceText}
                              </span>
                            )}
                          </div>
                        )}
                        {item.rentEnabled && item.rentDailyFromText && (
                          <div>
                            <span className="mr-1 text-[10px] text-gray-500">租</span>
                            <span className="text-[14px] font-bold text-amber-800 tabular-nums">
                              {item.rentDailyFromText}
                            </span>
                          </div>
                        )}
                      </div>
                    </div>
                  </button>
                </article>
              );
            })}
          </div>
        )}

        {/* 吸底勾选对比浮条 */}
        {selectedIds.length > 0 && (
          <div className="safe-bottom fixed inset-x-0 bottom-0 z-30 mx-auto flex max-w-md items-center justify-between gap-3 border-t border-gray-200/80 bg-white/95 px-4 py-3 backdrop-blur-md">
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => {
                  setSelectedIds([]);
                  setLimitHint("");
                }}
                className="cursor-pointer text-xs font-medium text-gray-500 hover:text-gray-800"
              >
                清空
              </button>
              <span className="text-xs text-gray-600 tabular-nums">
                已选 <strong className="text-teal-700">{selectedIds.length}/3</strong> 套
              </span>
            </div>
            <button
              type="button"
              disabled={selectedIds.length < 2}
              onClick={submitCompare}
              className="inline-flex min-h-10 cursor-pointer items-center gap-1.5 rounded-full bg-teal-700 px-4 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-teal-800 disabled:cursor-not-allowed disabled:bg-gray-300"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {selectedIds.length < 2
                ? "再选 1 套即可对比"
                : `AI 帮我对比（${selectedIds.length}/3）`}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
