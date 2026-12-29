"use client";

import { useState } from "react";
import { Building2, Calendar, ChevronRight, Flame, Info, MapPin, Navigation, Pause, Play, Sparkles, Video, Waves } from "lucide-react";
import type { CardHandlers } from "@/components/cards/types";
import { MapNavSheet } from "@/components/MapNavSheet";
import { fmtPrice } from "@/core/time";
import type { PropertySummary, RentalBootstrapData, RentalCard } from "../cards";
import { buildRentalQuery } from "./compare-pick";
import { openRentalMediaLightbox } from "./MediaLightbox";
import { RentalImage } from "./RentalImage";

function formatDur(sec?: number) {
  if (!sec || sec <= 0) return "实拍";
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
}

/** 横向对比卡：2–3 套房源核心参数 + 精确报价 + WebP 封面视频角标 + 无缝向右轮播 + 0-Token 底部微调胶囊 */
export function PropertyComparisonCard({
  card,
  h,
}: {
  card: Extract<RentalCard, { type: "property_comparison" }>;
  h: CardHandlers;
}) {
  const [manualPaused, setManualPaused] = useState(false);
  const [interacting, setInteracting] = useState(false);
  const enableMarquee = card.items.length > 1;
  const paused = manualPaused || interacting;
  const durationSec = Math.max(18, card.items.length * 7);

  const boot = h.bootstrap?.data as Partial<RentalBootstrapData> | undefined;
  const listingsHref = `/rental/listings${buildRentalQuery({
    city: boot?.city?.id,
    p: boot?.scopeProvider?.id ?? null,
    mode: boot?.mode ?? null,
  })}`;

  const openVideo = (p: PropertySummary) => {
    const items = p.primaryVideo
      ? [p.primaryVideo]
      : [{ id: p.id, type: "IMAGE" as const, roomTag: "cover", posterUrl: p.coverUrl, url: p.coverUrl, caption: p.subtitle }];
    openRentalMediaLightbox({
      propertyId: p.id,
      propertyTitle: p.title,
      saleEnabled: p.saleEnabled,
      rentEnabled: p.rentEnabled,
      items,
      initialIndex: 0,
    });
  };

  const renderPropertyTile = (p: PropertySummary, key: string) => (
    <div
      key={key}
      className="flex w-[248px] shrink-0 flex-col overflow-hidden rounded-xl border border-gray-200/80 bg-white shadow-2xs"
    >
            {/* 封面 + 视频时长角标 */}
            <button
              type="button"
              onClick={() => openVideo(p)}
              className="group relative h-[132px] w-full cursor-pointer overflow-hidden bg-slate-800 text-left"
            >
              <RentalImage
                src={p.coverUrl}
                alt={p.title}
                loading="lazy"
                draggable={false}
                className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                fallbackClassName="h-full w-full"
              />
              <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/70 via-transparent to-black/30" />
              {p.hasVideo && (
                <span className="absolute top-2 left-2 inline-flex items-center gap-1 rounded-full bg-black/65 px-2 py-0.5 text-[10px] font-semibold text-white backdrop-blur-xs">
                  <Play className="h-2.5 w-2.5 fill-current" />
                  {formatDur(p.videoDurationSec)}
                </span>
              )}
              <span className="absolute top-2 right-2 rounded-full bg-white/90 px-2 py-0.5 text-[10px] font-medium text-gray-800">
                {p.districtName}·{p.communityName}
              </span>
              <div className="absolute inset-x-2.5 bottom-2">
                <p className="truncate text-[13px] font-bold text-white drop-shadow-xs">{p.title}</p>
              </div>
            </button>

            {/* 核心硬参数与价格 */}
            <div className="flex flex-1 flex-col justify-between p-2.5">
              <div className="space-y-1.5">
                <div className="flex flex-wrap gap-1 text-[10px]">
                  <span className="rounded bg-gray-100 px-1.5 py-0.5 font-medium text-gray-700">
                    {p.layout} · {p.areaSqm}㎡
                  </span>
                  {p.hasCentralHeating && (
                    <span className="inline-flex items-center gap-0.5 rounded bg-amber-50 px-1.5 py-0.5 font-medium text-amber-800">
                      <Flame className="h-2.5 w-2.5" />
                      集中供暖
                    </span>
                  )}
                  {p.hasElevator && (
                    <span className="rounded bg-teal-50 px-1.5 py-0.5 font-medium text-teal-800">电梯</span>
                  )}
                  {p.seaView && (
                    <span className="inline-flex items-center gap-0.5 rounded bg-sky-50 px-1.5 py-0.5 font-medium text-sky-800">
                      <Waves className="h-2.5 w-2.5" />
                      看海
                    </span>
                  )}
                </div>

                {/* 精确价格区块 */}
                <div className="rounded-lg bg-[#FAF8F5] px-2.5 py-1.5">
                  {card.intent === "SALE" && p.salePriceText ? (
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-base font-bold text-teal-800 tabular-nums">{p.salePriceText}</span>
                      {p.saleUnitPriceText && (
                        <span className="text-[10px] text-gray-500 tabular-nums">{p.saleUnitPriceText}</span>
                      )}
                    </div>
                  ) : p.rentQuote ? (
                    <div>
                      <div className="flex items-baseline justify-between gap-1">
                        <span className="text-base font-bold text-teal-800 tabular-nums">
                          {fmtPrice(p.rentQuote.estPriceCents)}
                        </span>
                        <span className="text-[10px] text-gray-500 tabular-nums">
                          约 {fmtPrice(p.rentQuote.avgDailyCents)}/晚
                        </span>
                      </div>
                      {p.rentQuote.discountLabel && (
                        <p className="mt-0.5 text-[10px] font-medium text-amber-700">{p.rentQuote.discountLabel}</p>
                      )}
                    </div>
                  ) : (
                    <span className="text-sm font-bold text-teal-800 tabular-nums">
                      {p.rentDailyFromText || p.salePriceText || "面议"}
                    </span>
                  )}
                </div>

                {p.matchReason && <p className="text-[11px] font-medium text-teal-700">{p.matchReason}</p>}
                <p className="truncate text-[10px] text-gray-400">商户：{p.providerName}</p>
              </div>

              {/* 0-Token 单套操作按钮 */}
              <div className="mt-2.5 grid grid-cols-3 gap-1.5">
                <button
                  type="button"
                  disabled={h.busy}
                  onClick={() =>
                    h.sendAction({ type: "view_property", propertyId: p.id }, { role: "user", content: `看「${p.communityName}」详情` })
                  }
                  className="min-h-8 cursor-pointer rounded-lg border border-gray-200 bg-white text-[11px] font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                >
                  详情
                </button>
                <button
                  type="button"
                  disabled={h.busy}
                  onClick={() =>
                    h.sendAction(
                      { type: "open_viewing_picker", propertyId: p.id, intent: card.intent },
                      { role: "user", content: `约看「${p.title}」` },
                    )
                  }
                  className="min-h-8 cursor-pointer rounded-lg border border-teal-200 bg-teal-50 text-[11px] font-semibold text-teal-800 hover:bg-teal-100 disabled:opacity-50"
                >
                  约看房
                </button>
                {p.rentEnabled ? (
                  <button
                    type="button"
                    disabled={h.busy}
                    onClick={() =>
                      h.sendAction(
                        {
                          type: "open_stay_calendar",
                          propertyId: p.id,
                          days: card.stayRange?.days ?? 7,
                        },
                        { role: "user", content: `查「${p.communityName}」空房算价` },
                      )
                    }
                    className="min-h-8 cursor-pointer rounded-lg bg-teal-700 text-[11px] font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
                  >
                    算价订
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={h.busy}
                    onClick={() =>
                      h.sendAction(
                        { type: "open_viewing_picker", propertyId: p.id, intent: "SALE", preferredMode: "VIDEO" },
                        { role: "user", content: `视频看「${p.communityName}」` },
                      )
                    }
                    className="min-h-8 cursor-pointer rounded-lg bg-teal-700 text-[11px] font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
                  >
                    视频看
                  </button>
                )}
              </div>
            </div>
          </div>
  );

  return (
    <div className="w-full max-w-[340px] overflow-hidden rounded-2xl border border-gray-200/80 bg-white shadow-sm">
      <div className="flex items-center justify-between gap-2 border-b border-gray-100 bg-[#FAF8F5] px-3.5 py-2.5">
        <span className="inline-flex min-w-0 items-center gap-1.5 truncate text-xs font-bold text-gray-900">
          <Sparkles className="h-3.5 w-3.5 shrink-0 text-teal-700" />
          <span className="truncate">
            {card.intent === "SALE" ? "在售房源横向对比" : "可住房源实时对比"}
            {card.stayRange ? ` · ${card.stayRange.days}晚` : ""}
          </span>
        </span>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => h.navigate(listingsHref)}
            className="inline-flex cursor-pointer items-center gap-0.5 rounded-full bg-teal-50 px-2 py-1 text-[11px] font-medium text-teal-800 transition hover:bg-teal-100"
          >
            全部房源
            <ChevronRight className="h-3 w-3" />
          </button>
          {enableMarquee && (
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
          )}
        </div>
      </div>

      {card.relaxedReason && (
        <div className="border-b border-amber-100 bg-amber-50/90 px-3.5 py-2 text-[11px] leading-snug text-amber-900">
          {card.relaxedReason}
        </div>
      )}

      {/* 横向无缝向右自动轮播视口（严禁列表渲染 <video>，一律 WebP 封面 + 角标按需播放） */}
      {enableMarquee ? (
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
                {card.items.map((p) => renderPropertyTile(p, `${dupIdx}-${p.id}`))}
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="flex justify-center p-3">
          {card.items.map((p) => renderPropertyTile(p, p.id))}
        </div>
      )}

      {/* 底部 0-Token 微调胶囊 */}
      {card.chips && card.chips.length > 0 && (
        <div className="flex flex-wrap gap-1.5 border-t border-gray-100 bg-gray-50/70 px-3 py-2">
          {card.chips.map((c) => (
            <button
              key={c.label}
              type="button"
              disabled={h.busy}
              onClick={() => h.sendAction(c.action, { role: "user", content: c.label })}
              className="cursor-pointer rounded-full border border-teal-700/25 bg-white px-2.5 py-1 text-[11px] font-medium text-teal-800 transition hover:bg-teal-50 disabled:opacity-50"
            >
              {c.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** 房源图文与视频详情卡 */
export function PropertyDetailCard({
  card,
  h,
}: {
  card: Extract<RentalCard, { type: "property_detail" }>;
  h: CardHandlers;
}) {
  const p = card.property;
  const [navOpen, setNavOpen] = useState(false);
  const boot = h.bootstrap?.data as Partial<RentalBootstrapData> | undefined;
  const sameCommunityHref = `/rental/listings${buildRentalQuery({
    city: boot?.city?.id ?? p.cityId,
    p: boot?.scopeProvider?.id ?? null,
    mode: boot?.mode ?? null,
    intent: "ALL",
    communityId: p.communityId,
  })}`;
  const communityMeta = [
    p.buildYear ? `建于 ${p.buildYear} 年` : "",
    `距海约 ${p.beachDistanceM}m`,
    p.elevatorNote,
  ]
    .filter(Boolean)
    .join(" · ");
  const openAt = (idx: number) => {
    const items = p.media.length
      ? p.media
      : [{ id: p.id, type: "IMAGE" as const, roomTag: "cover", posterUrl: p.coverUrl, url: p.coverUrl, caption: p.subtitle }];
    openRentalMediaLightbox({
      propertyId: p.id,
      propertyTitle: p.title,
      saleEnabled: p.saleEnabled,
      rentEnabled: p.rentEnabled,
      items,
      initialIndex: idx,
    });
  };

  return (
    <div className="w-full max-w-[340px] overflow-hidden rounded-2xl border border-gray-200/80 bg-white shadow-sm">
      {/* 主图 / 实拍视频入口 */}
      <button
        type="button"
        onClick={() => openAt(0)}
        className="group relative block h-[176px] w-full cursor-pointer overflow-hidden bg-slate-900 text-left"
      >
        <RentalImage
          src={p.coverUrl}
          alt={p.title}
          className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
          fallbackClassName="h-full w-full"
        />
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/75 via-black/15 to-transparent" />
        {p.hasVideo && (
          <span className="absolute top-3 left-3 inline-flex items-center gap-1.5 rounded-full bg-teal-700/95 px-3 py-1 text-xs font-semibold text-white shadow-sm">
            <Play className="h-3 w-3 fill-current" />
            播放实拍视频 {formatDur(p.videoDurationSec)}
          </span>
        )}
        <div className="absolute inset-x-3 bottom-2.5 text-white">
          <p className="text-[15px] font-bold leading-snug">{p.title}</p>
          <p className="mt-0.5 flex items-center gap-1 text-[11px] text-white/85">
            <MapPin className="h-3 w-3" />
            {p.districtName} · {p.communityName} · 距海约 {p.beachDistanceM}m
          </p>
        </div>
      </button>

      {/* 多图缩略条 */}
      {p.media.length > 1 && (
        <div className="no-scrollbar flex gap-1.5 overflow-x-auto border-b border-gray-100 bg-gray-50 px-3 py-2">
          {p.media.map((m, idx) => (
            <button
              key={m.id}
              type="button"
              onClick={() => openAt(idx)}
              className="relative h-12 w-16 shrink-0 cursor-pointer overflow-hidden rounded-lg border border-gray-200"
            >
              <RentalImage
                src={m.posterUrl}
                alt={m.caption || m.roomTag}
                loading="lazy"
                className="h-full w-full object-cover"
                fallbackClassName="h-full w-full"
                iconClassName="h-3.5 w-3.5"
              />
              {m.type === "VIDEO" && (
                <span className="absolute inset-0 flex items-center justify-center bg-black/35 text-white">
                  <Play className="h-3.5 w-3.5 fill-current" />
                </span>
              )}
            </button>
          ))}
        </div>
      )}

      <div className="space-y-2.5 p-3.5 text-xs text-gray-700">
        {/* 无录播视频时智能引导预约微信视频带看 */}
        {!p.hasVideo && (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-teal-100 bg-teal-50/70 px-3 py-2 text-[11px] text-teal-900">
            <span>该房暂无录播视频，支持预约 30 分钟微信视频实时带看</span>
            <button
              type="button"
              disabled={h.busy}
              onClick={() =>
                h.sendAction(
                  { type: "open_viewing_picker", propertyId: p.id, preferredMode: "VIDEO" },
                  { role: "user", content: "预约 30 分钟微信视频实时带看" },
                )
              }
              className="shrink-0 cursor-pointer rounded-full bg-teal-700 px-2.5 py-1 font-semibold text-white"
            >
              约视频看
            </button>
          </div>
        )}

        {/* 价格双轨 */}
        <div className="grid grid-cols-2 gap-2">
          {p.saleEnabled && p.salePriceText && (
            <div className="rounded-xl bg-[#FAF8F5] p-2.5">
              <div className="text-[10px] text-gray-500">参考售价</div>
              <div className="mt-0.5 text-base font-bold text-teal-800 tabular-nums">{p.salePriceText}</div>
              {p.saleRights && <div className="mt-0.5 truncate text-[10px] text-gray-500">{p.saleRights}</div>}
            </div>
          )}
          {p.rentEnabled && p.rentDailyFromText && (
            <div className="rounded-xl bg-[#FAF8F5] p-2.5">
              <div className="text-[10px] text-gray-500">按天租房</div>
              <div className="mt-0.5 text-base font-bold text-teal-800 tabular-nums">{p.rentDailyFromText}</div>
              {p.rentMinStayDays && <div className="mt-0.5 text-[10px] text-gray-500">{p.rentMinStayDays} 晚起住 · 阶梯折扣</div>}
            </div>
          )}
        </div>

        {/* 关键硬参数 */}
        <div className="flex flex-wrap gap-1.5 text-[11px]">
          <span className="inline-flex items-center gap-1 rounded-md bg-gray-100 px-2 py-0.5">
            <Building2 className="h-3 w-3 text-gray-500" />
            {p.layout} · {p.areaSqm}㎡ · {p.floorInfo}
          </span>
          <span className="rounded-md bg-gray-100 px-2 py-0.5">{p.orientation}</span>
          {p.hasCentralHeating && <span className="rounded-md bg-amber-50 px-2 py-0.5 font-medium text-amber-800">市政集中供暖</span>}
          {p.hasElevator && <span className="rounded-md bg-teal-50 px-2 py-0.5 font-medium text-teal-800">有电梯</span>}
          {p.unitCount > 1 && <span className="rounded-md bg-sky-50 px-2 py-0.5 font-medium text-sky-800">同房型 {p.unitCount} 套</span>}
        </div>

        <p className="leading-relaxed text-gray-600">{p.description}</p>

        {p.rentUtilityNote && (
          <p className="rounded-lg bg-gray-50 px-2.5 py-1.5 text-[11px] text-gray-500">水电与押金：{p.rentUtilityNote}</p>
        )}

        {/* 小区档案区：地址导航 + 建成年份/距海/电梯 + 配套标签 + 攻略与同小区联动 */}
        <div className="space-y-2 rounded-xl border border-gray-200/70 bg-[#FAF8F5] p-2.5">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1 text-xs font-bold text-gray-900">
                <MapPin className="h-3.5 w-3.5 shrink-0 text-teal-700" />
                <span className="truncate">{p.communityName}</span>
              </div>
              <p className="mt-0.5 truncate text-[11px] text-gray-500">{p.communityAddress}</p>
            </div>
            <button
              type="button"
              onClick={() => setNavOpen(true)}
              aria-label={`导航至${p.communityName}`}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full border border-teal-700/25 bg-white px-2.5 py-1 text-[11px] font-semibold text-teal-800 transition hover:bg-teal-50"
            >
              <Navigation className="h-3 w-3" />
              导航
            </button>
          </div>

          {communityMeta && <p className="text-[11px] leading-snug text-gray-600">{communityMeta}</p>}

          {p.communityTags.length > 0 && (
            <div className="flex flex-wrap gap-1 text-[10px]">
              {p.communityTags.slice(0, 5).map((tag) => (
                <span key={tag} className="rounded bg-white px-1.5 py-0.5 font-medium text-gray-600 ring-1 ring-gray-200/70">
                  {tag}
                </span>
              ))}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            <button
              type="button"
              disabled={h.busy}
              onClick={() =>
                h.sendAction(
                  { type: "community_guide", communityId: p.communityId },
                  { role: "user", content: `查看「${p.communityName}」配套与攻略` },
                )
              }
              className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-gray-200 bg-white px-2.5 py-1 text-[11px] font-medium text-gray-700 transition hover:border-teal-200 hover:bg-teal-50 hover:text-teal-800 disabled:opacity-50"
            >
              <Info className="h-3 w-3 text-teal-700" />
              小区配套与攻略
            </button>
            {p.sameCommunityCount > 1 && (
              <button
                type="button"
                onClick={() => h.navigate(sameCommunityHref)}
                className="inline-flex cursor-pointer items-center gap-0.5 rounded-full border border-teal-700/20 bg-teal-50 px-2.5 py-1 text-[11px] font-medium text-teal-800 transition hover:bg-teal-100"
              >
                本小区房源（{p.sameCommunityCount} 套）
                <ChevronRight className="h-3 w-3" />
              </button>
            )}
          </div>
        </div>

        {/* 底部转化按钮 */}
        <div className="grid grid-cols-2 gap-2 pt-1">
          <button
            type="button"
            disabled={h.busy}
            onClick={() =>
              h.sendAction(
                { type: "open_viewing_picker", propertyId: p.id, intent: p.saleEnabled ? "SALE" : "RENT" },
                { role: "user", content: `预约看「${p.title}」` },
              )
            }
            className="flex min-h-10 cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-teal-700/30 bg-teal-50 text-xs font-semibold text-teal-800 hover:bg-teal-100 disabled:opacity-50"
          >
            <Video className="h-3.5 w-3.5" />
            预约看房
          </button>
          {p.rentEnabled && (
            <button
              type="button"
              disabled={h.busy}
              onClick={() =>
                h.sendAction(
                  { type: "open_stay_calendar", propertyId: p.id, days: 7 },
                  { role: "user", content: `查「${p.title}」空房与算价` },
                )
              }
              className="flex min-h-10 cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-teal-700 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
            >
              <Calendar className="h-3.5 w-3.5" />
              查空房算价
            </button>
          )}
        </div>
      </div>
      <MapNavSheet
        open={navOpen}
        onClose={() => setNavOpen(false)}
        name={p.communityName}
        address={p.communityAddress}
        lat={p.communityLat}
        lng={p.communityLng}
      />
    </div>
  );
}
