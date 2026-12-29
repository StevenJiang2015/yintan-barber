"use client";

import type { NoticeCardData } from "@/core/cards";
import type { CardHandlers } from "./types";

const LEVEL = {
  info: "bg-gray-200/80 text-gray-700",
  success: "bg-teal-50 text-teal-800 border border-teal-200/70",
  warn: "bg-amber-50 text-amber-800 border border-amber-200/70",
};

/** 系统状态通知：居中紧凑条，可带快捷回复 */
export function NoticeCard({ card, h }: { card: NoticeCardData; h: CardHandlers }) {
  return (
    <div className="flex flex-col items-center gap-2">
      <div className={`max-w-[92%] rounded-xl px-3.5 py-1.5 text-center text-xs font-medium ${LEVEL[card.level]}`}>{card.text}</div>
      {card.replies?.length ? (
        <div className="flex flex-wrap justify-center gap-1.5">
          {card.replies.map((r) => (
            <button
              key={r}
              type="button"
              disabled={h.busy}
              onClick={() => h.sendText(r)}
              className="cursor-pointer rounded-full border border-teal-700/40 bg-white px-3 py-1 text-xs font-medium text-teal-800 transition hover:bg-teal-50 disabled:opacity-50"
            >
              {r}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
