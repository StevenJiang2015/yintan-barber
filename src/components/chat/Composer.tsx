"use client";

import { useState } from "react";
import { Send } from "lucide-react";

/** 底部固定输入区：快捷指令胶囊 + 文本输入框与发送按钮 */
export default function Composer({
  suggestions,
  busy,
  placeholder = "",
  onSend,
  onSuggestion,
}: {
  suggestions: string[];
  busy: boolean;
  placeholder?: string;
  onSend: (text: string) => void;
  onSuggestion: (text: string) => void;
}) {
  const [text, setText] = useState("");
  const send = () => {
    const t = text.trim();
    if (!t || busy) return;
    onSend(t);
    setText("");
  };
  return (
    <footer className="safe-bottom z-20 shrink-0 space-y-2 border-t border-gray-200/80 bg-white/95 px-3.5 pt-2.5 backdrop-blur-md">
      {suggestions.length > 0 && (
        <div className="no-scrollbar flex items-center gap-2 overflow-x-auto">
          {suggestions.map((s) => (
            <button
              key={s}
              type="button"
              disabled={busy}
              onClick={() => onSuggestion(s)}
              className="shrink-0 cursor-pointer rounded-full border border-gray-200/90 bg-[#FAF8F5] px-3 py-1.5 text-xs font-medium text-gray-700 transition hover:border-teal-600/50 hover:text-teal-800 active:scale-[0.97] disabled:opacity-50"
            >
              {s}
            </button>
          ))}
        </div>
      )}
      <div className="flex items-center gap-2">
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && send()}
          onFocus={(e) => setTimeout(() => e.target.scrollIntoView({ block: "end" }), 300)}
          maxLength={300}
          enterKeyHint="send"
          placeholder={placeholder}
          className="min-h-11 min-w-0 flex-1 rounded-xl border border-transparent bg-gray-100/90 px-3.5 text-sm text-gray-900 placeholder:text-gray-400 transition focus:border-teal-700 focus:bg-white focus:outline-none"
        />
        <button
          type="button"
          onClick={send}
          disabled={busy || !text.trim()}
          aria-label="发送消息"
          className={`flex min-h-11 shrink-0 items-center justify-center gap-1 rounded-xl px-4 text-sm font-semibold transition active:scale-[0.97] ${
            !busy && text.trim()
              ? "cursor-pointer bg-teal-700 text-white shadow-xs hover:bg-teal-800"
              : "cursor-not-allowed bg-gray-200 text-gray-400"
          }`}
        >
          <Send className="h-4 w-4" />
          <span>发送</span>
        </button>
      </div>
      <div className="text-center text-[10px] text-gray-400">内容由 AI 生成，价格与时段以确认卡为准</div>
    </footer>
  );
}
