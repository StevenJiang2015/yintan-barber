"use client";

import { Sparkles } from "lucide-react";
import { mergeKnowledgeSourcesCards } from "@/core/cards";
import type { ChatMessage } from "@/scenes/cards";
import CardView from "../cards/CardView";
import type { CardHandlers } from "../cards/types";
import { ChatMarkdown } from "./ChatMarkdown";

export default function MessageList({
  messages,
  h,
  typing,
  statusText,
}: {
  messages: ChatMessage[];
  h: CardHandlers;
  typing: boolean;
  statusText?: string | null;
}) {
  return (
    <div className="space-y-4 px-3.5 py-4">
      {messages.map((m) => {
        if (m.role === "event") {
          return (
            <div key={m.id} className="flex flex-col items-center space-y-2.5">
              {m.cards ? mergeKnowledgeSourcesCards(m.cards).map((c, i) => <CardView key={i} card={c} h={h} />) : null}
            </div>
          );
        }
        if (m.role === "user") {
          const cardOnly = !m.content && !!m.cards?.length;
          if (cardOnly && m.cards) {
            return (
              <div key={m.id} className="flex flex-col items-end space-y-2">
                {m.cards.map((c, i) => <CardView key={i} card={c} h={h} />)}
              </div>
            );
          }
          return (
            <div key={m.id} className="flex justify-end">
              <div className="max-w-[82%] rounded-2xl rounded-tr-sm bg-teal-700 px-3.5 py-2.5 text-[14px] leading-relaxed text-white shadow-xs tabular-nums">
                {m.content}
                {m.cards ? mergeKnowledgeSourcesCards(m.cards).map((c, i) => <CardView key={i} card={c} h={h} />) : null}
              </div>
            </div>
          );
        }
        return (
          <div key={m.id} className="flex items-start gap-2">
            <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-gray-200/80 bg-white text-teal-700 shadow-2xs">
              <Sparkles className="h-4 w-4" />
            </div>
            <div className="min-w-0 flex-1 space-y-2.5">
              {m.content ? (
                <div className="inline-block max-w-[92%] rounded-2xl rounded-tl-sm border border-gray-200/70 bg-white px-3.5 py-2.5 text-[14px] leading-relaxed text-[#1F2937] shadow-2xs tabular-nums">
                  <ChatMarkdown text={m.content} />
                </div>
              ) : null}
              {m.cards ? mergeKnowledgeSourcesCards(m.cards).map((c, i) => <CardView key={i} card={c} h={h} />) : null}
            </div>
          </div>
        );
      })}
      {(typing || statusText) && (
        <div className="flex items-start gap-2">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-gray-200/80 bg-white text-teal-700 shadow-2xs">
            <Sparkles className="h-4 w-4" />
          </div>
          <div className="inline-flex items-center gap-2 rounded-2xl rounded-tl-sm border border-gray-200/70 bg-white px-4 py-2.5 shadow-2xs">
            <span className="inline-flex items-center gap-1">
              <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-teal-600/70 [animation-delay:-0.2s]" />
              <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-teal-600/70 [animation-delay:-0.1s]" />
              <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-teal-600/70" />
            </span>
            {statusText && <span className="text-xs text-gray-500">{statusText}</span>}
          </div>
        </div>
      )}
    </div>
  );
}
