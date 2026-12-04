"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import type { Card, ChatAction, ChatMessage, StreamEvent, StyleItem } from "@/scenes/cards";
import { api, ApiError, streamChat, type Session } from "../api";
import type { CardHandlers } from "../cards/types";
import { StatusPill } from "@/scenes/haircut/ui/BookingCards";
import MerchantPanel from "../merchant/MerchantPanel";
import Composer from "./Composer";
import MessageList from "./MessageList";
import Welcome from "./Welcome";
import Splash from "./Splash";
import { PICK_EVENT, PICK_STORAGE } from "../pick";

const POLL_MS = 15000;

/** 页面 1：根据 URL 参数切换模式（用户 / 商家 ?m= / 店主绑定 ?mb= / 评价 ?r= / 预约状态 ?b=） */
export default function ChatApp() {
  const params = useSearchParams();
  const m = params.get("m");
  const mb = params.get("mb");
  if (m || mb) return <MerchantPanel bookingId={m && m !== "list" ? m : null} token={params.get("t")} bindToken={mb} />;
  return <UserChat reviewId={params.get("r")} />;
}

function UserChat({ reviewId }: { reviewId: string | null }) {
  const router = useRouter();
  const [session, setSession] = useState<Session | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [typing, setTyping] = useState(false);
  const [error, setError] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);
  const busyRef = useRef(false);
  const lastIdRef = useRef<string | null>(null);

  const scrollToBottom = useCallback(() => {
    requestAnimationFrame(() => scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" }));
  }, []);

  const loadSession = useCallback(async () => {
    setSession(await api<Session>("/api/session"));
  }, []);

  const merge = useCallback((incoming: ChatMessage[]) => {
    if (!incoming.length) return;
    setMessages((prev) => {
      const ids = new Set(prev.map((x) => x.id));
      return [...prev, ...incoming.filter((x) => !ids.has(x.id))];
    });
    const last = incoming.at(-1)!;
    lastIdRef.current = last.id;
    if (last.suggestions?.length) setSuggestions(last.suggestions);
  }, []);

  /** 拉取新消息（店家确认等系统通知）并刷新会话（顶部预约状态条） */
  const refresh = useCallback(async () => {
    const after = lastIdRef.current;
    const res = await api<{ messages: ChatMessage[] }>(`/api/chat/history${after ? `?after=${after}` : ""}`);
    if (res.messages.length) {
      merge(res.messages);
      scrollToBottom();
      if (res.messages.some((x) => x.role === "event")) loadSession();
    }
  }, [merge, loadSession, scrollToBottom]);

  // 首次加载：会话 + 历史（只执行一次，避免开发模式下重复创建匿名用户）
  const initRef = useRef(false);
  useEffect(() => {
    if (initRef.current) return;
    initRef.current = true;
    (async () => {
      try {
        await loadSession();
        const res = await api<{ messages: ChatMessage[] }>("/api/chat/history");
        setMessages(res.messages);
        lastIdRef.current = res.messages.at(-1)?.id ?? null;
        const lastSug = [...res.messages].reverse().find((x) => x.role !== "user")?.suggestions;
        if (lastSug) setSuggestions(lastSug);
        if (res.messages.length) scrollToBottom();
      } catch (e) {
        setError(e instanceof ApiError ? e.message : "加载失败，请刷新重试");
      }
    })();
  }, [loadSession, scrollToBottom]);

  // 页面可见时轮询新消息（Serverless 下最简单可靠的“推送”）
  useEffect(() => {
    const t = setInterval(() => {
      if (document.visibilityState === "visible" && !busyRef.current) refresh().catch(() => {});
    }, POLL_MS);
    const onVis = () => document.visibilityState === "visible" && !busyRef.current && refresh().catch(() => {});
    document.addEventListener("visibilitychange", onVis);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [refresh]);

  const send = useCallback(
    async (body: { text?: string; action?: ChatAction }, userBubble: Omit<ChatMessage, "id" | "createdAt">) => {
      if (busyRef.current) return;
      busyRef.current = true;
      setBusy(true);
      setTyping(true);
      setError("");
      setSuggestions([]);
      const tmpUser: ChatMessage = { ...userBubble, id: `tmp-u-${Date.now()}`, createdAt: new Date().toISOString() };
      const tmpId = `tmp-a-${Date.now()}`;
      const reply: ChatMessage = { id: tmpId, role: "assistant", content: "", cards: [], createdAt: new Date().toISOString() };
      setMessages((prev) => [...prev, tmpUser]);
      scrollToBottom();

      let started = false;
      const update = (fn: (r: ChatMessage) => ChatMessage) => {
        if (!started) {
          started = true;
          setTyping(false);
          setMessages((prev) => [...prev, fn(reply)]);
        } else {
          setMessages((prev) => prev.map((x) => (x.id === tmpId || x.id === reply.id ? fn(x) : x)));
        }
      };
      try {
        await streamChat(body, (e: StreamEvent) => {
          if (e.t === "text") update((r) => ({ ...r, content: (r.content ?? "") + e.d }));
          else if (e.t === "card") update((r) => ({ ...r, cards: [...(r.cards ?? []), e.d as Card] }));
          else if (e.t === "suggest") setSuggestions(e.d);
          else if (e.t === "error") update((r) => ({ ...r, content: `${r.content ?? ""}${e.d}` }));
          else if (e.t === "done") {
            update((r) => ({ ...r, id: e.id }));
            reply.id = e.id;
            lastIdRef.current = e.id;
          }
          scrollToBottom();
        });
      } catch (e) {
        setError(e instanceof ApiError ? e.message : "网络开小差了，请重试");
        setSuggestions(["看发型", "我要预约", "门店信息"]);
      } finally {
        busyRef.current = false;
        setBusy(false);
        setTyping(false);
      }
    },
    [scrollToBottom],
  );

  const sendText = useCallback((text: string) => send({ text }, { role: "user", content: text }), [send]);
  const pick = useCallback((style: StyleItem) => send({ action: { type: "pick_style", styleId: style.id } }, { role: "user", cards: [{ type: "picked_style", style }] }), [send]);
  const quick = useCallback(
    (name: "styles" | "book" | "shop") => send({ action: { type: "quick", name } }, { role: "user", content: { styles: "✂️ 看发型", book: "📅 我要预约", shop: "🏠 门店信息" }[name] }),
    [send],
  );
  const openGallery = useCallback((gender?: string) => router.push(gender ? `/gallery?g=${gender}` : "/gallery"), [router]);

  // 图库“选这款，带回对话”：全屏层模式通过事件，直接打开图库页时通过 sessionStorage
  useEffect(() => {
    const consume = () => {
      const raw = sessionStorage.getItem(PICK_STORAGE);
      if (!raw || !session) return;
      sessionStorage.removeItem(PICK_STORAGE);
      pick(JSON.parse(raw) as StyleItem);
    };
    consume();
    window.addEventListener(PICK_EVENT, consume);
    return () => window.removeEventListener(PICK_EVENT, consume);
  }, [pick, session]);

  const h: CardHandlers = useMemo(
    () => ({
      session,
      busy,
      onPick: pick,
      onReply: sendText,
      onBooked: (msgs) => {
        merge(msgs);
        scrollToBottom();
        loadSession();
      },
      refresh: () => {
        refresh().catch(() => {});
      },
      openGallery,
    }),
    [session, busy, pick, sendText, merge, scrollToBottom, loadSession, refresh, openGallery],
  );

  // 从“评价邀请”通知进入（?r=）：若当前对话中没有该评价卡，则在末尾补一张
  const displayMessages = useMemo(() => {
    if (!reviewId || messages.some((x) => x.cards?.some((c) => c.type === "review" && c.bookingId === reviewId))) return messages;
    return [...messages, { id: `review-${reviewId}`, role: "event" as const, cards: [{ type: "review" as const, bookingId: reviewId, title: "本次服务" }], createdAt: "" }];
  }, [messages, reviewId]);

  if (!session) return error ? <div className="p-6 text-center text-red-600">{error}</div> : <Splash />;

  const active = session.active;
  return (
    <div className="mx-auto flex h-dvh max-w-lg flex-col bg-gray-100">
      <header className="flex items-center justify-between bg-gray-900 px-4 py-3 text-white">
        <div className="truncate font-semibold">💈 {session.shop.name}</div>
        <div className="flex shrink-0 gap-4 text-lg">
          <button aria-label="门店信息" onClick={() => quick("shop")} disabled={busy}>
            📍
          </button>
          <a aria-label="拨打电话" href={`tel:${session.shop.phone}`}>
            📞
          </a>
          {session.isOwner && (
            <Link aria-label="商家模式" href="/?m=list" className="text-sm leading-7 text-amber-300">
              商家
            </Link>
          )}
        </div>
      </header>

      <div ref={scrollRef} className="flex-1 overflow-y-auto overscroll-contain">
        {active && (
          <button onClick={() => sendText("我的预约")} disabled={busy} className="flex w-full items-center justify-between gap-2 bg-amber-50 px-4 py-2 text-left text-[15px]">
            <span className="truncate">
              {active.status === "PENDING" ? "⏳" : "✅"} {active.startText} · <StatusPill b={active} />
            </span>
            <span className="text-gray-400">›</span>
          </button>
        )}
        <Welcome
          shop={session.shop}
          busy={busy}
          onQuick={quick}
          onBanner={(b) =>
            b.kind === "style" && b.styleId ? pick({ id: b.styleId, title: b.title ?? "", img: b.img, priceText: "", tags: [], gender: "" }) : quick("shop")
          }
        />
        <MessageList messages={displayMessages} h={h} typing={typing} />
        {error && <div className="px-4 pb-3 text-center text-sm text-red-600">{error}</div>}
      </div>

      <Composer suggestions={suggestions} busy={busy} onSend={sendText} onSuggestion={(s) => (s === "查看全部发型" ? openGallery() : sendText(s))} />
    </div>
  );
}
