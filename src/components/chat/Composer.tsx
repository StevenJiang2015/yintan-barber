"use client";

import { useState } from "react";

/** 输入区：上下文快捷选项 + 常驻输入框 */
export default function Composer({ suggestions, busy, onSend, onSuggestion }: { suggestions: string[]; busy: boolean; onSend: (text: string) => void; onSuggestion: (text: string) => void }) {
  const [text, setText] = useState("");
  const send = () => {
    const t = text.trim();
    if (!t || busy) return;
    onSend(t);
    setText("");
  };
  return (
    <div className="safe-bottom border-t border-gray-200 bg-white">
      {suggestions.length > 0 && (
        <div className="no-scrollbar flex gap-2 overflow-x-auto px-3 pt-2">
          {suggestions.map((s) => (
            <button key={s} disabled={busy} onClick={() => onSuggestion(s)} className="shrink-0 rounded-full border border-amber-600 px-3 py-1 text-[15px] text-amber-700 disabled:opacity-50">
              {s}
            </button>
          ))}
        </div>
      )}
      <div className="flex items-end gap-2 px-3 pt-2">
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && send()}
          onFocus={(e) => setTimeout(() => e.target.scrollIntoView({ block: "end" }), 300)}
          maxLength={300}
          enterKeyHint="send"
          placeholder="想剪什么发型，直接说～"
          className="min-h-11 min-w-0 flex-1 rounded-full bg-gray-100 px-4 outline-none"
        />
        <button onClick={send} disabled={busy || !text.trim()} className="min-h-11 shrink-0 rounded-full bg-amber-600 px-5 font-semibold text-white disabled:bg-gray-300">
          发送
        </button>
      </div>
      <div className="pt-1 text-center text-[11px] text-gray-400">内容由 AI 生成，价格与时段以确认卡为准</div>
    </div>
  );
}
