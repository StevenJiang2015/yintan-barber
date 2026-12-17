"use client";

import { useMemo, useState } from "react";
import { Calendar, Check, ChevronRight, Sparkles, Users } from "lucide-react";
import type { CardHandlers } from "@/components/cards/types";
import type { HaircutCard } from "../cards";

type SlotPickerData = Extract<HaircutCard, { type: "slot_picker" }>;

/** 对话内时间槽选择卡：理发师 + 人数 + 3日切换（含余量状态）+ 时段网格 + 确认时间按钮 */
export function SlotPickerCard({ card, h }: { card: SlotPickerData; h: CardHandlers }) {
  const [stylistId, setStylistId] = useState(card.stylists.find((b) => b.isDefault)?.id ?? card.stylists[0]?.id ?? "any");
  const [people, setPeople] = useState(card.people || 1);
  const defaultDay = useMemo(() => {
    const idx = card.schedule.findIndex((d) => d.slots.some((s) => s.available));
    return idx >= 0 ? idx : 0;
  }, [card.schedule]);
  const [dayIndex, setDayIndex] = useState(defaultDay);
  const [selectedTime, setSelectedTime] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState<{ label: string; shortDate: string; time: string; people: number; stylistName: string } | null>(null);

  const currentDay = card.schedule[dayIndex] ?? card.schedule[0];
  const selectedStylist = card.stylists.find((b) => b.id === stylistId) ?? card.stylists[0];

  const nextAvailableDayIndex = useMemo(
    () => card.schedule.findIndex((day, idx) => idx !== dayIndex && day.slots.some((s) => s.available)),
    [card.schedule, dayIndex],
  );

  // 已提交后折叠为紧凑摘要条，避免重复操作
  if (confirmed) {
    return (
      <div className="w-full max-w-[320px] rounded-2xl border border-gray-200/80 bg-white px-4 py-3 shadow-xs flex items-center justify-between gap-3">
        <div className="min-w-0">
          <span className="inline-flex items-center gap-1 rounded-full bg-teal-50 px-2 py-0.5 text-[11px] font-medium text-teal-700">
            <Check className="h-3 w-3 stroke-[2.5]" />
            已选时段
          </span>
          <p className="mt-1 text-[14px] font-semibold text-gray-900 tabular-nums">
            {confirmed.label}（{confirmed.shortDate}）{confirmed.time} · {confirmed.people}人
          </p>
        </div>
        <span className="shrink-0 text-xs font-medium text-gray-500">{confirmed.stylistName}</span>
      </div>
    );
  }

  const hasAvailable = currentDay?.slots.some((s) => s.available);

  function submit() {
    if (!selectedTime || !currentDay || h.busy) return;
    const stylistName = selectedStylist?.name ?? "不指定";
    setConfirmed({ label: currentDay.label, shortDate: currentDay.shortDate, time: selectedTime, people, stylistName });
    const stylist = stylistName ? ` · ${stylistName}` : "";
    h.sendAction(
      { type: "pick_slot", date: currentDay.date, time: selectedTime, people, stylistName },
      { role: "user", content: `选择 ${currentDay.date.slice(5).replace("-", "/")} ${selectedTime} · ${people}人${stylist}` },
    );
  }

  return (
    <div className="w-full max-w-[320px] space-y-3 rounded-2xl border border-gray-200/80 bg-white p-3.5 shadow-sm">
      {/* 顶部标题 + 已选项目/款式 */}
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-sm font-bold text-gray-900">
          <Calendar className="h-4 w-4 shrink-0 text-teal-700" />
          选择到店时间
        </span>
        <span className="max-w-[140px] truncate rounded-md bg-teal-50 px-2 py-0.5 text-[11px] font-medium text-teal-800">
          {card.style?.title ?? card.serviceName}
        </span>
      </div>

      {/* 理发师横向胶囊 */}
      <div className="no-scrollbar flex gap-1.5 overflow-x-auto pb-0.5">
        {card.stylists.map((barber) => {
          const active = barber.id === stylistId;
          return (
            <button
              key={barber.id}
              type="button"
              disabled={h.busy}
              onClick={() => setStylistId(barber.id)}
              className={`flex min-h-9 shrink-0 cursor-pointer items-center gap-1 rounded-xl border px-3 py-1.5 text-xs font-medium transition ${
                active
                  ? "border-teal-700 bg-teal-50 text-teal-900 shadow-2xs"
                  : "border-transparent bg-gray-50 text-gray-700 hover:bg-gray-100"
              }`}
            >
              {barber.isDefault && <Sparkles className="h-3.5 w-3.5 shrink-0 text-teal-700" />}
              <span>{barber.name}</span>
              {barber.role && <span className="text-[10px] text-teal-700/80">({barber.role})</span>}
            </button>
          );
        })}
      </div>

      {/* 人数选择行 */}
      <div className="flex items-center justify-between gap-2 rounded-xl bg-[#FAF8F5] px-2.5 py-1.5">
        <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs font-medium text-gray-600">
          <Users className="h-3.5 w-3.5 shrink-0 text-teal-700" />
          人数
        </span>
        <div className="flex shrink-0 gap-1.5">
          {[1, 2, 3].map((n) => (
            <button
              key={n}
              type="button"
              disabled={h.busy}
              onClick={() => setPeople(n)}
              className={`min-h-7 min-w-9 cursor-pointer whitespace-nowrap rounded-lg border px-2 text-xs font-semibold tabular-nums transition ${
                people === n
                  ? "border-teal-700 bg-teal-700 text-white"
                  : "border-gray-200 bg-white text-gray-700 hover:border-teal-600/50"
              }`}
            >
              {n}人
            </button>
          ))}
        </div>
      </div>

      {/* 3列日期切换条 */}
      <div className="grid grid-cols-3 gap-1.5">
        {card.schedule.map((day, idx) => {
          const active = idx === dayIndex;
          const statusColor =
            day.status === "已满" ? "text-gray-400" : day.status === "紧张" ? "text-amber-600" : "text-emerald-600";
          return (
            <button
              key={day.date}
              type="button"
              disabled={h.busy}
              onClick={() => {
                setDayIndex(idx);
                setSelectedTime(null);
              }}
              className={`flex cursor-pointer flex-col items-center justify-center rounded-xl border px-1 py-2 transition ${
                active
                  ? "border-teal-700 bg-teal-700 text-white shadow-xs"
                  : "border-gray-100 bg-gray-50 text-gray-800 hover:bg-gray-100"
              }`}
            >
              <span className="text-xs font-semibold">{day.label}</span>
              <span className={`mt-0.5 text-[11px] tabular-nums ${active ? "text-teal-100" : "text-gray-500"}`}>
                {day.shortDate}
              </span>
              <span className={`mt-0.5 text-[10px] font-medium ${active ? "text-teal-50" : statusColor}`}>
                {day.status}
              </span>
            </button>
          );
        })}
      </div>

      {/* 时间槽 3x2 网格 或 当日已满智能引导 */}
      {!hasAvailable ? (
        <div className="space-y-2.5 rounded-xl border border-dashed border-gray-200 bg-gray-50/70 px-2 py-5 text-center">
          <p className="text-xs text-gray-500">
            {currentDay?.label}（{currentDay?.shortDate}）所示时段均已约满
          </p>
          {nextAvailableDayIndex !== -1 && (
            <button
              type="button"
              onClick={() => {
                setDayIndex(nextAvailableDayIndex);
                setSelectedTime(null);
              }}
              className="inline-flex min-h-9 cursor-pointer items-center gap-0.5 rounded-xl border border-teal-200/80 bg-teal-50 px-3.5 text-xs font-semibold text-teal-800 transition hover:bg-teal-100/70 active:scale-[0.98]"
            >
              查看 {card.schedule[nextAvailableDayIndex].label} 最早可约
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-3 gap-2">
          {currentDay.slots.map((slot) => {
            const active = selectedTime === slot.time;
            return (
              <button
                key={slot.time}
                type="button"
                disabled={!slot.available || h.busy}
                onClick={() => setSelectedTime(slot.time)}
                className={`min-h-11 rounded-xl border text-sm font-semibold tabular-nums transition ${
                  !slot.available
                    ? "cursor-not-allowed border-transparent bg-gray-100 text-gray-400 line-through"
                    : active
                      ? "cursor-pointer border-teal-700 bg-teal-700 text-white shadow-xs"
                      : "cursor-pointer border-gray-200 bg-white text-gray-800 hover:border-teal-600/50 active:scale-[0.97]"
                }`}
              >
                {slot.time}
              </button>
            );
          })}
        </div>
      )}

      {/* 卡片底部确认按钮 */}
      <button
        type="button"
        disabled={!selectedTime || h.busy}
        onClick={submit}
        className={`flex min-h-11 w-full items-center justify-center rounded-xl text-sm font-semibold tabular-nums transition active:scale-[0.98] ${
          !selectedTime || h.busy
            ? "cursor-not-allowed bg-gray-100 text-gray-400"
            : "cursor-pointer bg-teal-700 text-white shadow-xs hover:bg-teal-800"
        }`}
      >
        {selectedTime ? `确认时间 ${currentDay.label} ${selectedTime} · ${people}人` : "请先点选一个时间"}
      </button>
    </div>
  );
}
