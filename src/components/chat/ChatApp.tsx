"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import type { Card, ChatMessage, StreamEvent } from "@/scenes/cards";
import { getSceneClient } from "@/scenes/ui";
import { api, ApiError, streamChat, type BootstrapEnvelope } from "../api";
import type { CardHandlers, OptimisticUserBubble } from "../cards/types";
import Composer from "./Composer";
import MessageList from "./MessageList";
import Splash from "./Splash";

const POLL_MS = 15000;

function toQueryString(params: Record<string, string | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v) q.set(k, v);
  }
  const s = q.toString();
  return s ? `?${s}` : "";
}

/** 通用对话壳层：通过 sceneId 从 SceneClientConfig 注册表驱动顶栏、欢迎流、状态条与特殊工作台 */
export default function ChatApp({ sceneId = "haircut" }: { sceneId?: string }) {
  const params = useSearchParams();
  const config = getSceneClient(sceneId);
  const overlay = config.renderOverlayMode?.(params);
  if (overlay) return overlay;
  return <SceneChatShell key={sceneId} sceneId={sceneId} />;
}

function SceneChatShell({ sceneId }: { sceneId: string }) {
  const router = useRouter();
  const params = useSearchParams();
  const config = getSceneClient(sceneId);

  const scopeKeyRaw = params.toString();
  const scope = useMemo(() => {
    const sp = new URLSearchParams(scopeKeyRaw);
    return config.parseScope ? config.parseScope(sp) : {};
  }, [config, scopeKeyRaw]);

  const [bootstrap, setBootstrap] = useState<BootstrapEnvelope<unknown> | null>(null);
  const [loadedHistoryKey, setLoadedHistoryKey] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [typing, setTyping] = useState(false);
  const [statusText, setStatusText] = useState<string | null>(null);
  const [error, setError] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);
  const busyRef = useRef(false);
  const lastIdRef = useRef<string | null>(null);

  const scrollToBottom = useCallback(() => {
    requestAnimationFrame(() => scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" }));
  }, []);

  const loadBootstrap = useCallback(async () => {
    const qs = toQueryString(scope);
    setBootstrap(await api<BootstrapEnvelope<unknown>>(`/api/scenes/${sceneId}/bootstrap${qs}`));
  }, [sceneId, scope]);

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

  /** 拉取新消息（商家确认等系统通知）并刷新场景启动态（顶部状态条） */
  const refresh = useCallback(async () => {
    const after = lastIdRef.current ?? undefined;
    const qs = toQueryString({ scene: sceneId, after, ...scope });
    const res = await api<{ messages: ChatMessage[] }>(`/api/chat/history${qs}`);
    if (res.messages.length) {
      merge(res.messages);
      scrollToBottom();
      if (res.messages.some((x) => x.role === "event")) loadBootstrap();
    }
  }, [sceneId, scope, merge, loadBootstrap, scrollToBottom]);

  // 首次加载（或 scene/scope 变化时）：启动态 + 历史
  const loadedKeyRef = useRef<string | null>(null);
  const loadKey = `${sceneId}:${JSON.stringify(scope)}`;
  useEffect(() => {
    if (loadedKeyRef.current === loadKey) return;
    loadedKeyRef.current = loadKey;
    (async () => {
      try {
        await loadBootstrap();
        const qs = toQueryString({ scene: sceneId, ...scope });
        const res = await api<{ messages: ChatMessage[] }>(`/api/chat/history${qs}`);
        if (!busyRef.current) {
          setMessages(res.messages);
          lastIdRef.current = res.messages.at(-1)?.id ?? null;
          const lastSug = [...res.messages].reverse().find((x) => x.role !== "user")?.suggestions;
          if (lastSug) setSuggestions(lastSug);
        } else {
          setMessages((prev) => {
            const ids = new Set(prev.map((x) => x.id));
            return [...res.messages.filter((x) => !ids.has(x.id)), ...prev];
          });
        }
        setLoadedHistoryKey(loadKey);
        if (res.messages.length) scrollToBottom();
      } catch (e) {
        setError(e instanceof ApiError ? e.message : "加载失败，请刷新重试");
      }
    })();
  }, [loadKey, sceneId, scope, loadBootstrap, scrollToBottom]);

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
    async (body: { text?: string; action?: unknown }, userBubble: OptimisticUserBubble) => {
      if (busyRef.current) return;
      busyRef.current = true;
      setBusy(true);
      setTyping(true);
      setStatusText(null);
      setError("");
      setSuggestions([]);

      const tmpUser: ChatMessage = { ...userBubble, id: `tmp-u-${Date.now()}`, createdAt: new Date().toISOString() };
      const tmpId = `tmp-a-${Date.now()}`;
      const reply: ChatMessage = { id: tmpId, role: "assistant", content: "", cards: [], createdAt: new Date().toISOString() };
      setMessages((prev) => [...prev, tmpUser]);
      scrollToBottom();

      let started = false;
      let latestReply = reply;
      const update = (fn: (r: ChatMessage) => ChatMessage) => {
        if (!started) {
          started = true;
          latestReply = fn(reply);
          setTyping(false);
          setStatusText(null);
          setMessages((prev) => [...prev, latestReply]);
        } else {
          latestReply = fn(latestReply);
          setMessages((prev) => {
            const idx = prev.findIndex((x) => x.id === tmpId || x.id === reply.id);
            if (idx === -1) return [...prev, latestReply];
            return prev.map((x) => (x.id === tmpId || x.id === reply.id ? fn(x) : x));
          });
        }
      };

      const hasScope = Object.keys(scope).length > 0;
      try {
        await streamChat({ scene: sceneId, ...(hasScope ? { scope } : {}), ...body }, (e: StreamEvent) => {
          if (e.t === "status") {
            setStatusText(e.d);
          } else if (e.t === "reset") {
            // 洁净降级：清空本轮已输出的半截气泡与闭包缓存，避免重发卡片时追加重复
            setStatusText(null);
            latestReply = { ...latestReply, content: "", cards: [] };
            if (started) {
              setMessages((prev) => prev.map((x) => (x.id === tmpId || x.id === reply.id ? { ...x, content: "", cards: [] } : x)));
            }
          } else if (e.t === "text") {
            setStatusText(null);
            update((r) => ({ ...r, content: (r.content ?? "") + e.d }));
          } else if (e.t === "card") {
            setStatusText(null);
            update((r) => ({ ...r, cards: [...(r.cards ?? []), e.d as Card] }));
          } else if (e.t === "suggest") {
            setSuggestions(e.d);
          } else if (e.t === "error") {
            setStatusText(null);
            update((r) => ({ ...r, content: `${r.content ?? ""}${e.d}` }));
          } else if (e.t === "done") {
            setStatusText(null);
            update((r) => ({ ...r, id: e.id }));
            reply.id = e.id;
            lastIdRef.current = e.id;
          }
          scrollToBottom();
        });
      } catch (e) {
        setError(e instanceof ApiError ? e.message : "网络开小差了，请重试");
        setSuggestions([...config.defaultSuggestions]);
      } finally {
        busyRef.current = false;
        setBusy(false);
        setTyping(false);
        setStatusText(null);
      }
    },
    [sceneId, scope, config.defaultSuggestions, scrollToBottom],
  );

  const sendText = useCallback((text: string) => send({ text }, { role: "user", content: text }), [send]);
  const sendAction = useCallback(
    (action: unknown, optimisticBubble: OptimisticUserBubble) => send({ action }, optimisticBubble),
    [send],
  );
  const navigate = useCallback((href: string) => router.push(href), [router]);

  const resetChat = useCallback(async () => {
    if (busyRef.current) return;
    setError("");
    try {
      const qs = toQueryString({ scene: sceneId, ...scope });
      await api(`/api/chat/history${qs}`, { method: "DELETE" });
      setMessages([]);
      setSuggestions([]);
      lastIdRef.current = null;
      loadBootstrap();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "重置失败，请稍后再试");
    }
  }, [sceneId, scope, loadBootstrap]);

  // 挂载场景自定义副作用（如有）：必须等 bootstrap 与首次历史消息都就绪后再消费待办动作，避免历史返回覆盖在途流式回复
  config.useSceneEffects?.({ ready: !!bootstrap && loadedHistoryKey === loadKey, sendAction });

  const h: CardHandlers = useMemo(
    () => ({
      bootstrap,
      busy,
      sendText,
      sendAction,
      onCommitted: (msgs) => {
        merge(msgs);
        scrollToBottom();
        loadBootstrap();
      },
      refresh: () => {
        refresh().catch(() => {});
      },
      navigate,
    }),
    [bootstrap, busy, sendText, sendAction, merge, scrollToBottom, loadBootstrap, refresh, navigate],
  );

  const displayMessages = useMemo(() => {
    if (!bootstrap) return messages;
    return config.buildInitialMessages({ data: bootstrap.data, params, messages });
  }, [bootstrap, config, params, messages]);

  if (!bootstrap) return error ? <div className="p-6 text-center text-red-600">{error}</div> : <Splash />;

  const quickCommands = suggestions.length > 0 ? suggestions : [...config.defaultSuggestions];

  const handleQuickChip = (label: string) => {
    if (config.handleSuggestion?.(label, { sendText, sendAction, navigate })) return;
    sendText(label);
  };

  const Header = config.Header;
  const StatusBanner = config.StatusBanner;

  return (
    <div className="min-h-dvh bg-[#EFECE6] text-[#1F2937]">
      <div className="relative mx-auto flex h-dvh max-w-md flex-col overflow-hidden bg-[#FAF8F5] shadow-[0_0_40px_rgba(0,0,0,0.06)]">
        <Header data={bootstrap.data} busy={busy} sendAction={sendAction} onReset={resetChat} />
        {StatusBanner ? <StatusBanner data={bootstrap.data} busy={busy} sendAction={sendAction} /> : null}

        <main ref={scrollRef} className="flex-1 overflow-y-auto overscroll-contain">
          <MessageList messages={displayMessages} h={h} typing={typing} statusText={statusText} />
          {error && <div className="px-4 pb-3 text-center text-xs text-red-600">{error}</div>}
        </main>

        <Composer
          suggestions={quickCommands}
          busy={busy}
          placeholder={config.getPlaceholder ? config.getPlaceholder(bootstrap.data) : ""}
          onSend={sendText}
          onSuggestion={handleQuickChip}
        />
      </div>
    </div>
  );
}
