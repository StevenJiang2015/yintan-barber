"use client";

import { BookOpen, ChevronDown } from "lucide-react";
import type { KnowledgeSourcesCardData } from "@/core/cards";

/** 跨场景通用卡片：RAG 知识检索来源溯源（默认折叠，点击可核查参考出处） */
export function KnowledgeSourcesCard({ card }: { card: KnowledgeSourcesCardData }) {
  if (!card.sources.length) return null;
  const uniqueTitles = [...new Set(card.sources.map((s) => s.title))];

  return (
    <details className="group w-full max-w-[320px] rounded-xl border border-gray-200/80 bg-white/90 px-3 py-2 text-xs text-gray-600 shadow-2xs">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 font-medium text-gray-700">
        <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
          <BookOpen className="h-3.5 w-3.5 shrink-0 text-teal-700" />
          <span className="truncate">参考资料：{uniqueTitles.slice(0, 2).join(" · ")}</span>
        </span>
        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-gray-400 transition-transform group-open:rotate-180" />
      </summary>
      <div className="mt-2 space-y-2 border-t border-gray-100 pt-2">
        {card.sources.map((s, i) => (
          <div key={i} className="rounded-lg bg-[#FAF8F5] px-2.5 py-1.5">
            <div className="font-semibold text-gray-800">
              {s.title}
              {s.heading ? <span className="font-normal text-gray-500"> · {s.heading}</span> : null}
            </div>
            <p className="mt-0.5 line-clamp-3 text-[11px] leading-relaxed text-gray-600">{s.excerpt}</p>
          </div>
        ))}
      </div>
    </details>
  );
}
