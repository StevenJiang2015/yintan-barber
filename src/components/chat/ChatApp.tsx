"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ChevronRight, MapPin, Phone, RotateCcw, Scissors } from "lucide-react";
import type { Card, ChatAction, ChatMessage, StreamEvent, StyleItem } from "@/scenes/cards";
import { api, ApiError, streamChat, type Session } from "../api";
import type { CardHandlers } from "../cards/types";
import { StatusPill } from "@/scenes/haircut/ui/BookingCards";
import MerchantPanel from "../merchant/MerchantPanel";
import Composer from "./Composer";
import MessageList from "./MessageList";
import Splash from "./Splash";
import { PICK_EVENT, PICK_STORAGE } from "../pick";

const POLL_MS = 15000;
const DEFAULT_QUICK_COMMANDS = ["精选发型", "预约理发", "门店地址", "营业时间"];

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
        setSuggestions(DEFAULT_QUICK_COMMANDS);
      } finally {
        busyRef.current = false;
        setBusy(false);
        setTyping(false);
      }
    },
    [scrollToBottom],
  );

  const sendText = useCallback((text: string) => send({ text }, { role: "user", content: text }), [send]);
  const pick = useCallback(
    (style: StyleItem) =>
      send({ action: { type: "pick_style", styleId: style.id } }, { role: "user", cards: [{ type: "picked_style", style }] }),
    [send],
  );
  const pickSlot = useCallback(
    (slot: { date: string; time: string; people: number; stylistName?: string }) => {
      const stylist = slot.stylistName ? ` · ${slot.stylistName}` : "";
      send(
        { action: { type: "pick_slot", ...slot } },
        { role: "user", content: `选择 ${slot.date.slice(5).replace("-", "/")} ${slot.time} · ${slot.people}人${stylist}` },
      );
    },
    [send],
  );
  const quick = useCallback(
    (name: "styles" | "book" | "shop") =>
      send(
        { action: { type: "quick", name } },
        { role: "user", content: { styles: "精选发型", book: "预约理发", shop: "门店地址" }[name] },
      ),
    [send],
  );
  const openGallery = useCallback((gender?: string) => router.push(gender ? `/gallery?g=${gender}` : "/gallery"), [router]);

  const resetChat = useCallback(async () => {
    if (busyRef.current) return;
    setError("");
    try {
      await api("/api/chat/history", { method: "DELETE" });
      setMessages([]);
      setSuggestions([]);
      lastIdRef.current = null;
      loadSession();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "重置失败，请稍后再试");
    }
  }, [loadSession]);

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
      onPickSlot: pickSlot,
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
    [session, busy, pick, pickSlot, sendText, merge, scrollToBottom, loadSession, refresh, openGallery],
  );

  // 首条欢迎消息 + 自动轮播发型卡片直接融入对话流，留出绝大部分空间给对话区
  const displayMessages = useMemo(() => {
    const welcomeMsg: ChatMessage | null = session
      ? {
          id: "welcome-intro",
          role: "assistant",
          content: `您好！欢迎来到${session.shop.name}。我是您的 AI 预约助手，直接点选下方发型即可 30 秒完成预约：`,
          cards: session.featuredStyles.length
            ? [{ type: "styles", items: session.featuredStyles, total: session.totalStyles }]
            : undefined,
          createdAt: "",
        }
      : null;

    const base = welcomeMsg ? [welcomeMsg, ...messages] : messages;
    if (!reviewId || base.some((x) => x.cards?.some((c) => c.type === "review" && c.bookingId === reviewId))) return base;
    return [
      ...base,
      { id: `review-${reviewId}`, role: "event" as const, cards: [{ type: "review" as const, bookingId: reviewId, title: "本次服务" }], createdAt: "" },
    ];
  }, [session, messages, reviewId]);

  if (!session) return error ? <div className="p-6 text-center text-red-600">{error}</div> : <Splash />;

  const active = session.active;
  const quickCommands = suggestions.length > 0 ? suggestions : DEFAULT_QUICK_COMMANDS;

  const handleQuickChip = (label: string) => {
    if (label === "查看全部发型") return openGallery();
    if (label === "精选发型") return quick("styles");
    if (label === "预约理发") return quick("book");
    if (label === "门店地址") return quick("shop");
    sendText(label);
  };

  return (
    <div className="min-h-dvh bg-[#EFECE6] text-[#1F2937]">
      <div className="relative mx-auto flex h-dvh max-w-md flex-col overflow-hidden bg-[#FAF8F5] shadow-[0_0_40px_rgba(0,0,0,0.06)]">
        {/* 顶部吸顶极简标题栏 */}
        <header className="z-20 shrink-0 border-b border-gray-200/80 bg-white/95 px-4 py-3 backdrop-blur-md">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-teal-700 text-white shadow-2xs">
                  <Scissors className="h-4 w-4" />
                </span>
                <h1 className="truncate text-[15px] font-bold tracking-tight text-gray-900">
                  {session.shop.name} · AI 预约助手
                </h1>
              </div>

              <div className="mt-1.5 flex items-center gap-2 text-[11px] text-gray-500">
                <span className="inline-flex shrink-0 items-center gap-1 font-medium text-emerald-700 tabular-nums">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" />
                  营业中 · {session.shop.hoursText.replace(/（.*?）/, "")}
                </span>
                <span className="text-gray-300">|</span>
                <button
                  type="button"
                  onClick={() => quick("shop")}
                  disabled={busy}
                  className="inline-flex min-w-0 cursor-pointer items-center gap-0.5 truncate text-left hover:text-teal-700"
                >
                  <MapPin className="h-3 w-3 shrink-0 text-gray-400" />
                  <span className="truncate">{session.shop.address}</span>
                </button>
              </div>
            </div>

            {/* 右侧操作：一键拨号 + 重新开始对话 +（店主可见）商家入口 */}
            <div className="flex shrink-0 items-center gap-1.5">
              {session.isOwner && (
                <Link
                  aria-label="商家模式"
                  href="/?m=list"
                  className="rounded-full border border-teal-200 bg-teal-50 px-2.5 py-1.5 text-xs font-semibold text-teal-800 hover:bg-teal-100"
                >
                  商家
                </Link>
              )}
              <a
                href={`tel:${session.shop.phone}`}
                aria-label="拨打门店电话"
                title={`拨打 ${session.shop.phone}`}
                className="flex h-9 w-9 items-center justify-center rounded-full border border-gray-200 bg-gray-50 text-gray-700 transition hover:border-teal-200 hover:bg-teal-50 hover:text-teal-700 active:scale-95"
              >
                <Phone className="h-4 w-4" />
              </a>
              <button
                type="button"
                onClick={resetChat}
                disabled={busy}
                aria-label="重新开始对话"
                title="重新开始对话"
                className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border border-gray-200 bg-gray-50 text-gray-700 transition hover:border-amber-200 hover:bg-amber-50 hover:text-amber-700 active:scale-95 disabled:opacity-50"
              >
                <RotateCcw className="h-4 w-4" />
              </button>
            </div>
          </div>
        </header>

        {/* 老用户回访：进行中预约紧凑状态条 */}
        {active && (
          <button
            type="button"
            onClick={() => send({ action: { type: "show_booking", bookingId: active.id } }, { role: "user", content: "查看我的预约" })}
            disabled={busy}
            className="flex w-full shrink-0 cursor-pointer items-center justify-between gap-2 border-b border-teal-100 bg-teal-50/80 px-4 py-2 text-left text-xs transition hover:bg-teal-50"
          >
            <span className="flex min-w-0 items-center gap-2 truncate text-teal-950">
              <StatusPill b={active} />
              <span className="truncate font-medium tabular-nums">{active.startText}</span>
            </span>
            <ChevronRight className="h-4 w-4 shrink-0 text-teal-700/70" />
          </button>
        )}

        {/* 中间主对话流区域（占据绝大部分屏幕空间） */}
        <main ref={scrollRef} className="flex-1 overflow-y-auto overscroll-contain">
          <MessageList messages={displayMessages} h={h} typing={typing} />
          {error && <div className="px-4 pb-3 text-center text-xs text-red-600">{error}</div>}
        </main>

        {/* 底部固定快捷指令 + 输入区 */}
        <Composer suggestions={quickCommands} busy={busy} onSend={sendText} onSuggestion={handleQuickChip} />
      </div>
    </div>
  );
}
