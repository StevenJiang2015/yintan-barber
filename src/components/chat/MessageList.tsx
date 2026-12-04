"use client";

import type { ChatMessage } from "@/scenes/cards";
import CardView from "../cards/CardView";
import type { CardHandlers } from "../cards/types";

export default function MessageList({ messages, h, typing }: { messages: ChatMessage[]; h: CardHandlers; typing: boolean }) {
  return (
    <div className="space-y-3 px-4 py-3">
      {messages.map((m) => {
        if (m.role === "event") {
          return (
            <div key={m.id} className="space-y-2">
              {m.cards?.map((c, i) => <CardView key={i} card={c} h={h} />)}
            </div>
          );
        }
        if (m.role === "user") {
          return (
            <div key={m.id} className="flex justify-end">
              <div className="max-w-[80%] rounded-2xl rounded-tr-sm bg-amber-600 px-3.5 py-2 text-white">
                {m.content}
                {m.cards?.map((c, i) => <CardView key={i} card={c} h={h} />)}
              </div>
            </div>
          );
        }
        return (
          <div key={m.id} className="space-y-2">
            {m.content ? (
              <div className="flex">
                <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-tl-sm bg-white px-3.5 py-2 shadow-sm">{m.content}</div>
              </div>
            ) : null}
            {m.cards?.map((c, i) => <CardView key={i} card={c} h={h} />)}
          </div>
        );
      })}
      {typing && (
        <div className="typing flex w-16 justify-center gap-1 rounded-2xl bg-white px-3 py-3 text-gray-400 shadow-sm">
          <span>●</span>
          <span>●</span>
          <span>●</span>
        </div>
      )}
    </div>
  );
}
