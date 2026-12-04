"use client";

import type { CommonCard } from "@/core/cards";
import type { CardHandlers } from "./types";

const LEVEL = { info: "bg-gray-200 text-gray-700", success: "bg-emerald-100 text-emerald-800", warn: "bg-amber-100 text-amber-800" };

/** 系统状态通知：居中灰色条，可带快捷回复 */
export function NoticeCard({ card, h }: { card: CommonCard; h: CardHandlers }) {
  return (
    <div className="flex flex-col items-center gap-2">
      <div className={`max-w-[90%] rounded-lg px-3 py-1.5 text-center text-[15px] ${LEVEL[card.level]}`}>{card.text}</div>
      {card.replies?.length ? (
        <div className="flex flex-wrap justify-center gap-2">
          {card.replies.map((r) => (
            <button key={r} disabled={h.busy} onClick={() => h.onReply(r)} className="rounded-full border border-amber-600 px-3 py-1 text-sm text-amber-700 disabled:opacity-50">
              {r}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
