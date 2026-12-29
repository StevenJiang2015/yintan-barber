"use client";

import { useState } from "react";
import { AlertTriangle, ChevronDown, ChevronUp, Crown } from "lucide-react";
import type { MerchantOverview } from "../domain/overview";

function fmtGb(mb: number): string {
  if (mb >= 1024) return `${(mb / 1024).toFixed(1)}G`;
  return `${mb}M`;
}

function fmtDateShort(iso: string | null): string {
  if (!iso) return "长期有效";
  return iso.slice(0, 10);
}

function ratioPct(used: number, limit: number): number {
  if (limit <= 0) return 0;
  return Math.min(100, Math.round((used / limit) * 100));
}

function barColor(pct: number, lapsed: boolean): string {
  if (lapsed || pct >= 95) return "bg-red-500";
  if (pct >= 80) return "bg-amber-500";
  return "bg-teal-600";
}

/** 商户工作台顶部紧凑「套餐与用量条」：默认单行展示核心指标，点击展开详情 */
export default function MerchantPlanStrip({ overview }: { overview: MerchantOverview | null }) {
  const [expanded, setExpanded] = useState(false);

  if (!overview) return null;

  const isLapsed = overview.state === "LAPSED";
  const isGrace = overview.state === "GRACE";
  const expiringSoon = overview.daysLeft !== null && overview.daysLeft <= 14 && overview.daysLeft > 0;

  const expiryText = isLapsed
    ? "已过期"
    : isGrace
      ? `宽限期（已超 ${Math.abs(overview.daysLeft ?? 0)} 天）`
      : overview.daysLeft !== null
        ? `剩 ${overview.daysLeft} 天`
        : "长期有效";

  const toneClass = isLapsed
    ? "border-red-200 bg-red-50/90 text-red-900"
    : isGrace || expiringSoon
      ? "border-amber-200 bg-amber-50/90 text-amber-950"
      : "border-teal-200/70 bg-teal-50/60 text-teal-950";

  const items = [
    {
      label: "在架房源",
      used: overview.activeProperties,
      limit: overview.activePropertiesLimit,
      text: `${overview.activeProperties}/${overview.activePropertiesLimit} 套`,
    },
    {
      label: "本月视频",
      used: overview.videoUsedMb,
      limit: overview.videoLimitMb,
      text: `${fmtGb(overview.videoUsedMb)}/${fmtGb(overview.videoLimitMb)}`,
    },
    {
      label: "带看顾问",
      used: overview.activeStaff,
      limit: overview.staffLimit,
      text: `${overview.activeStaff}/${overview.staffLimit} 人`,
    },
    {
      label: "今日 AI 对比",
      used: overview.aiCompareUsedToday,
      limit: overview.aiCompareLimitDay,
      text: `${overview.aiCompareUsedToday}/${overview.aiCompareLimitDay} 次`,
    },
  ];

  return (
    <div className={`mx-4 mt-3 rounded-xl border px-3 py-2 text-[11px] transition ${toneClass}`}>
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full cursor-pointer items-center justify-between gap-2 text-left"
      >
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 tabular-nums">
          <span className="inline-flex items-center gap-1 font-bold">
            {isLapsed || isGrace ? (
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600" />
            ) : (
              <Crown className="h-3.5 w-3.5 shrink-0 text-teal-700" />
            )}
            {overview.planLabel}
          </span>
          <span className={isLapsed ? "font-semibold text-red-700" : isGrace || expiringSoon ? "font-semibold text-amber-800" : "text-gray-600"}>
            {expiryText}
          </span>
          <span className="text-gray-400">·</span>
          <span>
            房源 <strong>{overview.activeProperties}/{overview.activePropertiesLimit}</strong>
          </span>
          <span className="text-gray-400">·</span>
          <span>
            视频 <strong>{fmtGb(overview.videoUsedMb)}/{fmtGb(overview.videoLimitMb)}</strong>
          </span>
          <span className="text-gray-400">·</span>
          <span>
            顾问 <strong>{overview.activeStaff}/{overview.staffLimit}</strong>
          </span>
        </div>
        {expanded ? <ChevronUp className="h-3.5 w-3.5 shrink-0 opacity-70" /> : <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-70" />}
      </button>

      {expanded && (
        <div className="mt-2.5 space-y-2 border-t border-black/10 pt-2.5">
          <div className="flex items-center justify-between text-[11px] opacity-80">
            <span>到期日期：{fmtDateShort(overview.planExpiresAt)}</span>
            <span>全部房源 {overview.totalProperties} 套 · 待审草稿 {overview.pendingDrafts} 条</span>
          </div>

          <div className="grid grid-cols-2 gap-2">
            {items.map((item) => {
              const pct = ratioPct(item.used, item.limit);
              return (
                <div key={item.label} className="rounded-lg bg-white/80 p-2">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-gray-600">{item.label}</span>
                    <span className="font-semibold text-gray-900 tabular-nums">{item.text}</span>
                  </div>
                  <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-gray-200/80">
                    <div
                      className={`h-full rounded-full transition-all ${barColor(pct, isLapsed)}`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          {(isLapsed || isGrace || expiringSoon) && (
            <div className="rounded-lg bg-white/80 px-2.5 py-1.5 text-[11px] leading-relaxed text-gray-700">
              {isLapsed
                ? "套餐已过期：已暂停新增房源、新增顾问、视频播放与 AI 对比；存量房源、封面与订单不受影响，请联系平台管理员续费恢复。"
                : "套餐临近到期或处于 7 天宽限期，如需续费、升级档位或加购流量包，请联系平台管理员。"}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
