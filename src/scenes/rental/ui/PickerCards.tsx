"use client";

import { useMemo, useState } from "react";
import { AlertTriangle, Calendar, Check, Clock, Users, Video } from "lucide-react";
import type { CardHandlers } from "@/components/cards/types";
import { fmtPrice } from "@/core/time";
import type { RentalCard, RentalViewingMode } from "../cards";

type TimeSlot = { time: string; available: boolean };

/** 按开始时间把当天全部时间点分为上午（<12:00）/ 下午（12:00–17:59）/ 晚上（≥18:00），空分组不显示 */
export function groupSlotsByPeriod(slots: readonly TimeSlot[]): { label: string; slots: TimeSlot[] }[] {
  const periods: { label: string; test: (h: number) => boolean }[] = [
    { label: "上午", test: (hr) => hr < 12 },
    { label: "下午", test: (hr) => hr >= 12 && hr < 18 },
    { label: "晚上", test: (hr) => hr >= 18 },
  ];
  return periods
    .map((p) => ({ label: p.label, slots: slots.filter((s) => p.test(Number(s.time.slice(0, 2)))) }))
    .filter((g) => g.slots.length > 0);
}

/** 看房时段选择卡（实地 45m / 微信视频 30m 切换 + 在租客提示 + 7 天日期条 + 当天全部时间点分组展示） */
export function ViewingSlotPickerCard({
  card,
  h,
}: {
  card: Extract<RentalCard, { type: "viewing_slot_picker" }>;
  h: CardHandlers;
}) {
  const defaultDay = useMemo(() => {
    const idx = card.schedule.findIndex((d) => d.slots.some((s) => s.available));
    return idx >= 0 ? idx : 0;
  }, [card.schedule]);

  const [mode, setMode] = useState<RentalViewingMode>(card.defaultMode);
  const [dayIndex, setDayIndex] = useState(defaultDay);
  const [selectedTime, setSelectedTime] = useState<string | null>(null);
  const [guests, setGuests] = useState(1);
  const [done, setDone] = useState<string | null>(null);

  const day = card.schedule[dayIndex] ?? card.schedule[0];
  const freeSlots = useMemo(() => (day?.slots ?? []).filter((s) => s.available), [day]);
  const slotGroups = useMemo(() => groupSlotsByPeriod(day?.slots ?? []), [day]);

  if (done) {
    return (
      <div className="flex w-full max-w-[330px] items-center justify-between gap-2 rounded-2xl border border-gray-200/80 bg-white px-4 py-3 text-xs shadow-xs">
        <div>
          <span className="inline-flex items-center gap-1 rounded-full bg-teal-50 px-2 py-0.5 text-[10px] font-medium text-teal-700">
            <Check className="h-3 w-3" />
            已选看房时段
          </span>
          <p className="mt-1 font-semibold text-gray-900 tabular-nums">{done}</p>
        </div>
        <span className="text-gray-500">{card.staffName}</span>
      </div>
    );
  }

  function submit() {
    if (!selectedTime || !day || h.busy) return;
    const modeLabel = mode === "VIDEO" ? "微信视频带看" : "实地看房";
    setDone(`${day.label}（${day.shortDate}）${selectedTime} · ${modeLabel}`);
    h.sendAction(
      {
        type: "pick_viewing_slot",
        propertyId: card.propertyId,
        intent: card.intent,
        viewingMode: mode,
        date: day.date,
        time: selectedTime,
        guests,
      },
      { role: "user", content: `预约 ${day.shortDate} ${selectedTime} · ${modeLabel}（${guests}人）` },
    );
  }

  return (
    <div className="w-full max-w-[330px] space-y-3 rounded-2xl border border-gray-200/80 bg-white p-3.5 shadow-sm">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-sm font-bold text-gray-900">
          <Clock className="h-4 w-4 text-teal-700" />
          预约看房时段
        </span>
        <span className="max-w-[140px] truncate rounded bg-teal-50 px-2 py-0.5 text-[11px] font-medium text-teal-800">
          {card.communityName}
        </span>
      </div>

      {/* 在租客冲突提示（不强行锁死，智能推荐微信视频带看） */}
      {(card.occupiedNotice || day?.occupiedByTenant) && (
        <div className="flex items-start gap-1.5 rounded-xl border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] leading-snug text-amber-900">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
          <span>{card.occupiedNotice ?? "当日有在住租客，建议优先选择 30 分钟微信视频实时带看。"}</span>
        </div>
      )}

      {/* 实地 vs 视频切换 + 人数 */}
      <div className="grid grid-cols-2 gap-1.5">
        <button
          type="button"
          onClick={() => setMode("IN_PERSON")}
          className={`min-h-9 cursor-pointer rounded-xl border text-xs font-semibold transition ${
            mode === "IN_PERSON" ? "border-teal-700 bg-teal-700 text-white" : "border-gray-200 bg-gray-50 text-gray-700"
          }`}
        >
          实地看房（45分）
        </button>
        <button
          type="button"
          onClick={() => setMode("VIDEO")}
          className={`flex min-h-9 cursor-pointer items-center justify-center gap-1 rounded-xl border text-xs font-semibold transition ${
            mode === "VIDEO" ? "border-teal-700 bg-teal-700 text-white" : "border-gray-200 bg-gray-50 text-gray-700"
          }`}
        >
          <Video className="h-3.5 w-3.5" />
          微信视频（30分）
        </button>
      </div>

      {/* 7 天日期条 */}
      <div className="no-scrollbar flex gap-1.5 overflow-x-auto pb-0.5">
        {card.schedule.map((d, idx) => (
          <button
            key={d.date}
            type="button"
            onClick={() => {
              setDayIndex(idx);
              setSelectedTime(null);
            }}
            className={`flex min-w-[60px] shrink-0 cursor-pointer flex-col items-center rounded-xl border px-2 py-1.5 text-[11px] transition ${
              idx === dayIndex ? "border-teal-700 bg-teal-50 text-teal-900" : "border-gray-200 bg-white text-gray-600"
            }`}
          >
            <span className="font-semibold">{d.label}</span>
            <span className="text-[10px] tabular-nums opacity-75">{d.shortDate}</span>
            <span className={`mt-0.5 text-[9px] ${d.occupiedByTenant ? "text-amber-600" : "text-emerald-700"}`}>
              {d.occupiedByTenant ? "有住客" : d.status}
            </span>
          </button>
        ))}
      </div>

      {/* 时段网格：不截断，按上午 / 下午 / 晚上分组展示当天全部时间点 */}
      {freeSlots.length > 0 ? (
        <p className="text-[11px] text-gray-500">
          当天可约 <span className="font-semibold tabular-nums text-gray-700">{freeSlots[0].time}</span> –{" "}
          <span className="font-semibold tabular-nums text-gray-700">{freeSlots[freeSlots.length - 1].time}</span>
          （开始时间，共 {freeSlots.length} 个）
        </p>
      ) : (
        <p className="rounded-lg bg-gray-50 px-2.5 py-2 text-[11px] text-gray-500">
          {day?.slots.length ? "当天时段已约满或已过，请选择其他日期" : "当天顾问休息，请选择其他日期"}
        </p>
      )}
      {slotGroups.map((g) => (
        <div key={g.label} className="space-y-1">
          <p className="text-[10px] font-medium text-gray-400">{g.label}</p>
          <div className="grid grid-cols-4 gap-1.5">
            {g.slots.map((s) => {
              const picked = selectedTime === s.time;
              return (
                <button
                  key={s.time}
                  type="button"
                  disabled={!s.available || h.busy}
                  onClick={() => setSelectedTime(s.time)}
                  className={`min-h-9 cursor-pointer rounded-lg border text-xs font-medium tabular-nums transition ${
                    picked
                      ? "border-teal-700 bg-teal-700 text-white"
                      : s.available
                        ? "border-gray-200 bg-white text-gray-800 hover:border-teal-300"
                        : "cursor-not-allowed border-gray-100 bg-gray-50 text-gray-300 line-through"
                  }`}
                >
                  {s.time}
                </button>
              );
            })}
          </div>
        </div>
      ))}

      {/* 同行人数 + 提交 */}
      <div className="flex items-center justify-between text-xs text-gray-600">
        <span className="inline-flex items-center gap-1">
          <Users className="h-3.5 w-3.5 text-gray-400" />
          看房人数（带看：{card.staffName}）
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setGuests((g) => Math.max(1, g - 1))}
            className="h-7 w-7 cursor-pointer rounded-full border border-gray-200 bg-gray-50 font-bold"
          >
            -
          </button>
          <span className="w-4 text-center font-semibold tabular-nums">{guests}</span>
          <button
            type="button"
            onClick={() => setGuests((g) => Math.min(6, g + 1))}
            className="h-7 w-7 cursor-pointer rounded-full border border-gray-200 bg-gray-50 font-bold"
          >
            +
          </button>
        </div>
      </div>

      <button
        type="button"
        disabled={!selectedTime || h.busy}
        onClick={submit}
        className="min-h-11 w-full cursor-pointer rounded-xl bg-teal-700 text-sm font-semibold text-white transition hover:bg-teal-800 disabled:cursor-not-allowed disabled:bg-gray-200 disabled:text-gray-400"
      >
        {selectedTime ? `确认 ${day?.shortDate} ${selectedTime} 看房` : "请先选择具体时间"}
      </button>
    </div>
  );
}

/** 按天租房空房月历与确定性阶梯算价卡 */
export function StayCalendarQuoteCard({
  card,
  h,
}: {
  card: Extract<RentalCard, { type: "stay_calendar_quote" }>;
  h: CardHandlers;
}) {
  const [checkIn, setCheckIn] = useState(card.checkIn);
  const [checkOut, setCheckOut] = useState(card.checkOut);
  const [guests, setGuests] = useState(card.guests);

  const dirty = checkIn !== card.checkIn || checkOut !== card.checkOut;

  const pickDays = (days: number) => {
    if (h.busy) return;
    h.sendAction(
      { type: "open_stay_calendar", propertyId: card.propertyId, checkIn, days, guests },
      { role: "user", content: `改按住 ${days} 天重新算价` },
    );
  };

  const recalc = () => {
    if (h.busy) return;
    h.sendAction(
      { type: "open_stay_calendar", propertyId: card.propertyId, checkIn, checkOut, guests },
      { role: "user", content: `核价 ${checkIn} 至 ${checkOut}` },
    );
  };

  const confirmDates = () => {
    if (h.busy || !card.available || dirty) return;
    h.sendAction(
      { type: "pick_stay_dates", propertyId: card.propertyId, checkIn, checkOut, guests },
      { role: "user", content: `确认入住 ${checkIn} 至 ${checkOut}（${guests}人）` },
    );
  };

  return (
    <div className="w-full max-w-[330px] space-y-3 rounded-2xl border border-gray-200/80 bg-white p-3.5 shadow-sm">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-sm font-bold text-gray-900">
          <Calendar className="h-4 w-4 text-teal-700" />
          空房日历与按天算价
        </span>
        <span className="max-w-[130px] truncate rounded bg-teal-50 px-2 py-0.5 text-[11px] font-medium text-teal-800">
          {card.communityName}
        </span>
      </div>

      {/* 快捷天数胶囊 */}
      <div className="flex flex-wrap gap-1.5">
        {[
          { d: Math.max(3, card.minStayDays), label: `${Math.max(3, card.minStayDays)}晚短住` },
          { d: 7, label: "7晚(9折)" },
          { d: 30, label: "30晚(7.2折)" },
          { d: 60, label: "60晚过冬" },
        ].map((opt) => (
          <button
            key={opt.d}
            type="button"
            disabled={h.busy}
            onClick={() => pickDays(opt.d)}
            className="cursor-pointer rounded-full border border-teal-700/25 bg-teal-50/60 px-2.5 py-1 text-[11px] font-medium text-teal-800 hover:bg-teal-100 disabled:opacity-50"
          >
            {opt.label}
          </button>
        ))}
      </div>

      {/* 起止日期输入 */}
      <div className="grid grid-cols-2 gap-2 text-xs">
        <label className="space-y-1">
          <span className="text-[11px] text-gray-500">入住日期</span>
          <input
            type="date"
            value={checkIn}
            onChange={(e) => setCheckIn(e.target.value)}
            className="min-h-9 w-full rounded-xl border border-gray-200 bg-gray-50 px-2 text-xs tabular-nums"
          />
        </label>
        <label className="space-y-1">
          <span className="text-[11px] text-gray-500">退房日期</span>
          <input
            type="date"
            value={checkOut}
            onChange={(e) => setCheckOut(e.target.value)}
            className="min-h-9 w-full rounded-xl border border-gray-200 bg-gray-50 px-2 text-xs tabular-nums"
          />
        </label>
      </div>

      {/* 近 14 天空房热力条 */}
      <div>
        <div className="mb-1 flex items-center justify-between text-[10px] text-gray-500">
          <span>近期实时空房预览（左闭右开）</span>
          <span>最少连住 {card.minStayDays} 晚</span>
        </div>
        <div className="grid grid-cols-7 gap-1">
          {card.calendar.slice(0, 14).map((d) => {
            const inRange = d.date >= checkIn && d.date < checkOut;
            return (
              <div
                key={d.date}
                className={`flex flex-col items-center rounded-lg border py-1 text-[10px] tabular-nums ${
                  d.availableUnits === 0
                    ? "border-gray-100 bg-gray-100 text-gray-400 line-through"
                    : inRange
                      ? "border-teal-600 bg-teal-50 font-semibold text-teal-900"
                      : "border-gray-100 bg-white text-gray-700"
                }`}
              >
                <span>{d.dayNum}</span>
                <span className="text-[9px] opacity-75">
                  {d.availableUnits > 0 ? `¥${Math.round(d.dailyCents / 100)}` : "满"}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* 算价明细或不可用提示 */}
      {card.unavailableNote && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          {card.unavailableNote}
        </div>
      )}

      {card.quote && (
        <div className="space-y-1.5 rounded-xl bg-[#FAF8F5] p-3 text-xs">
          <div className="flex items-baseline justify-between">
            <span className="font-semibold text-gray-800">共 {card.quote.days} 晚估算总价</span>
            <span className="text-lg font-bold text-teal-800 tabular-nums">{fmtPrice(card.quote.estPriceCents)}</span>
          </div>
          <div className="flex items-center justify-between text-[11px] text-gray-500 tabular-nums">
            <span>折合日均 {fmtPrice(card.quote.avgDailyCents)}/晚</span>
            {card.quote.savedCents > 0 && (
              <span className="font-semibold text-amber-700">已省 {fmtPrice(card.quote.savedCents)}</span>
            )}
          </div>
          <div className="space-y-0.5 border-t border-dashed border-gray-200 pt-1.5 text-[11px] text-gray-600">
            {card.quote.segments.map((seg, i) => (
              <div key={i} className="flex justify-between tabular-nums">
                <span>
                  {seg.label}（{seg.days}晚 × {fmtPrice(seg.dailyCents)}）
                </span>
                <span>{fmtPrice(seg.subtotalCents)}</span>
              </div>
            ))}
            {card.quote.discountLabel && (
              <div className="flex justify-between font-medium text-teal-700">
                <span>连住优惠</span>
                <span>{card.quote.discountLabel}</span>
              </div>
            )}
          </div>
          <p className="pt-1 text-[10px] leading-snug text-gray-500">
            押金 {fmtPrice(card.quote.depositCents)} · {card.quote.utilityNote} · 最终费用以商户确认为准
          </p>
        </div>
      )}

      {/* 入住人数 + 操作按钮 */}
      <div className="flex items-center justify-between text-xs text-gray-600">
        <span>入住人数（最多 {card.maxGuests} 人）</span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setGuests((g) => Math.max(1, g - 1))}
            className="h-7 w-7 cursor-pointer rounded-full border border-gray-200 bg-gray-50 font-bold"
          >
            -
          </button>
          <span className="w-4 text-center font-semibold tabular-nums">{guests}</span>
          <button
            type="button"
            onClick={() => setGuests((g) => Math.min(card.maxGuests, g + 1))}
            className="h-7 w-7 cursor-pointer rounded-full border border-gray-200 bg-gray-50 font-bold"
          >
            +
          </button>
        </div>
      </div>

      {dirty ? (
        <button
          type="button"
          disabled={h.busy}
          onClick={recalc}
          className="min-h-11 w-full cursor-pointer rounded-xl bg-amber-600 text-sm font-semibold text-white hover:bg-amber-700"
        >
          按新日期重新核价
        </button>
      ) : (
        <button
          type="button"
          disabled={!card.available || h.busy}
          onClick={confirmDates}
          className="min-h-11 w-full cursor-pointer rounded-xl bg-teal-700 text-sm font-semibold text-white hover:bg-teal-800 disabled:cursor-not-allowed disabled:bg-gray-200 disabled:text-gray-400"
        >
          {card.available ? "确认日期，生成租房意向单" : "当前日期暂满，请改选日期"}
        </button>
      )}
    </div>
  );
}
