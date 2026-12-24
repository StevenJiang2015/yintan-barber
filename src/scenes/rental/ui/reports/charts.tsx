"use client";

import type { FunnelStage, KpiItem, LineSeries } from "./mock-data";

/** 2×2 关键指标卡片网格 */
export function KpiRow({ items }: { items: readonly KpiItem[] }) {
  return (
    <div className="grid grid-cols-2 gap-2">
      {items.map((item) => (
        <div key={item.label} className="rounded-xl bg-[#FAF8F5] px-2.5 py-2">
          <div className="text-[10px] text-gray-500">{item.label}</div>
          <div
            className={`mt-0.5 text-[15px] font-bold tabular-nums ${
              item.tone === "teal"
                ? "text-teal-800"
                : item.tone === "amber"
                  ? "text-amber-700"
                  : "text-gray-900"
            }`}
          >
            {item.value}
          </div>
          {item.delta && <div className="mt-0.5 text-[10px] text-gray-500 tabular-nums">{item.delta}</div>}
        </div>
      ))}
    </div>
  );
}

/** 订单侧转化漏斗 */
export function FunnelChart({ stages }: { stages: readonly FunnelStage[] }) {
  const max = Math.max(1, ...stages.map((s) => s.count));
  return (
    <div className="space-y-2" role="img" aria-label="预约转化漏斗图">
      {stages.map((s, idx) => {
        const pct = Math.max(18, Math.round((s.count / max) * 100));
        const shade = idx === 0 ? "bg-teal-700" : idx === 1 ? "bg-teal-600" : "bg-emerald-600";
        return (
          <div key={s.label}>
            <div className="mb-1 flex items-center justify-between text-[11px]">
              <span className="font-medium text-gray-700">{s.label}</span>
              <span className="font-semibold text-gray-900 tabular-nums">
                {s.count} 单 · {s.rateText}
              </span>
            </div>
            <div className="h-5 w-full overflow-hidden rounded-lg bg-gray-100">
              <div
                className={`flex h-full items-center justify-end rounded-lg pr-2 text-[10px] font-semibold text-white transition-all ${shade}`}
                style={{ width: `${pct}%` }}
              >
                {s.rateText}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** 横向条形排行列表 */
export function BarList({
  items,
  barColor = "bg-teal-600",
  ariaLabel,
}: {
  items: readonly { label: string; value: number; display: string; hint?: string }[];
  barColor?: string;
  ariaLabel: string;
}) {
  const max = Math.max(1, ...items.map((i) => i.value));
  return (
    <div className="space-y-2" role="img" aria-label={ariaLabel}>
      {items.map((i) => {
        const pct = Math.max(4, Math.round((i.value / max) * 100));
        return (
          <div key={i.label}>
            <div className="mb-0.5 flex items-center justify-between gap-2 text-[11px]">
              <span className="truncate font-medium text-gray-700">{i.label}</span>
              <span className="shrink-0 font-semibold text-gray-900 tabular-nums">
                {i.display}
                {i.hint ? <span className="ml-1 font-normal text-amber-700">({i.hint})</span> : null}
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-gray-100">
              <div className={`h-full rounded-full ${barColor}`} style={{ width: `${pct}%` }} />
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** 轻量纯 SVG 折线趋势图 */
export function LineChart({
  labels,
  series,
  ariaLabel,
}: {
  labels: readonly string[];
  series: readonly LineSeries[];
  ariaLabel: string;
}) {
  const w = 300;
  const h = 112;
  const padX = 18;
  const padY = 14;
  const innerW = w - padX * 2;
  const innerH = h - padY * 2 - 14;
  const allVals = series.flatMap((s) => s.values);
  const maxVal = Math.max(1, ...allVals);
  const stepX = labels.length > 1 ? innerW / (labels.length - 1) : 0;

  return (
    <div>
      <svg viewBox={`0 0 ${w} ${h}`} className="w-full overflow-visible" role="img" aria-label={ariaLabel}>
        {[0, 0.5, 1].map((t) => {
          const y = padY + innerH * (1 - t);
          return <line key={t} x1={padX} y1={y} x2={w - padX} y2={y} stroke="#e5e7eb" strokeWidth="1" strokeDasharray="3 3" />;
        })}
        {series.map((s) => {
          const pts = s.values.map((v, idx) => {
            const x = padX + idx * stepX;
            const y = padY + innerH * (1 - v / maxVal);
            return { x, y, v };
          });
          const d = pts.map((p, idx) => `${idx === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
          return (
            <g key={s.label}>
              <path d={d} fill="none" stroke={s.color} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
              {pts.map((p, idx) => (
                <circle key={idx} cx={p.x} cy={p.y} r="3" fill="#fff" stroke={s.color} strokeWidth="2" />
              ))}
            </g>
          );
        })}
        {labels.map((lbl, idx) => (
          <text
            key={lbl}
            x={padX + idx * stepX}
            y={h - 2}
            textAnchor="middle"
            className="fill-gray-400 text-[9px]"
          >
            {lbl}
          </text>
        ))}
      </svg>
      {series.length > 1 && (
        <div className="mt-1 flex items-center justify-center gap-4 text-[10px] text-gray-600">
          {series.map((s) => (
            <span key={s.label} className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-full" style={{ backgroundColor: s.color }} />
              {s.label}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

/** 轻量纯 SVG 环形占比图 */
export function RingChart({
  primaryLabel,
  primaryValue,
  secondaryLabel,
  secondaryValue,
}: {
  primaryLabel: string;
  primaryValue: number;
  secondaryLabel: string;
  secondaryValue: number;
}) {
  const total = Math.max(1, primaryValue + secondaryValue);
  const r = 34;
  const c = 2 * Math.PI * r;
  const pLen = (primaryValue / total) * c;
  const pPct = Math.round((primaryValue / total) * 100);
  const sPct = 100 - pPct;

  return (
    <div className="flex items-center gap-4" role="img" aria-label={`${primaryLabel}${pPct}%，${secondaryLabel}${sPct}%`}>
      <svg viewBox="0 0 88 88" className="h-20 w-20 shrink-0">
        <circle cx="44" cy="44" r={r} fill="none" stroke="#f59e0b" strokeWidth="11" />
        <circle
          cx="44"
          cy="44"
          r={r}
          fill="none"
          stroke="#0f766e"
          strokeWidth="11"
          strokeDasharray={`${pLen} ${c}`}
          transform="rotate(-90 44 44)"
        />
        <text x="44" y="48" textAnchor="middle" className="fill-gray-900 text-[13px] font-bold">
          {pPct}%
        </text>
      </svg>
      <div className="space-y-1.5 text-xs">
        <div className="flex items-center gap-2">
          <span className="h-2.5 w-2.5 rounded-sm bg-teal-700" />
          <span className="text-gray-600">{primaryLabel}</span>
          <span className="font-bold text-gray-900 tabular-nums">
            {primaryValue} 组（{pPct}%）
          </span>
        </div>
        <div className="flex items-center gap-2">
          <span className="h-2.5 w-2.5 rounded-sm bg-amber-500" />
          <span className="text-gray-600">{secondaryLabel}</span>
          <span className="font-bold text-gray-900 tabular-nums">
            {secondaryValue} 组（{sPct}%）
          </span>
        </div>
      </div>
    </div>
  );
}

/** 带看时段热力格（星期 × 时段） */
export function Heatmap({
  weekdays,
  hours,
  matrix,
}: {
  weekdays: readonly string[];
  hours: readonly string[];
  matrix: readonly (readonly number[])[];
}) {
  const levelClass = (v: number) => {
    if (v >= 4) return "bg-teal-700 text-white";
    if (v === 3) return "bg-teal-500 text-white";
    if (v === 2) return "bg-teal-300 text-teal-950";
    if (v === 1) return "bg-teal-100 text-teal-900";
    return "bg-gray-100 text-gray-400";
  };

  return (
    <div className="space-y-1" role="img" aria-label="带看时段热力图">
      <div className="grid grid-cols-[20px_repeat(5,1fr)] gap-1 text-center text-[10px] text-gray-400">
        <span />
        {hours.map((h) => (
          <span key={h}>{h}</span>
        ))}
      </div>
      {matrix.map((row, rIdx) => (
        <div key={weekdays[rIdx]} className="grid grid-cols-[20px_repeat(5,1fr)] items-center gap-1">
          <span className="text-center text-[10px] font-medium text-gray-500">{weekdays[rIdx]}</span>
          {row.map((val, cIdx) => (
            <div
              key={cIdx}
              className={`flex h-6 items-center justify-center rounded text-[10px] font-semibold tabular-nums ${levelClass(val)}`}
            >
              {val > 0 ? val : "·"}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
