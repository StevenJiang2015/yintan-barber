"use client";

import type { BookingView, ShopInfo, StreamEvent, StyleItem } from "@/scenes/cards";

export type BootstrapUser = {
  id: string;
  hasPhone: boolean;
  phoneMasked?: string;
  wechat: boolean;
};

export type BootstrapEnvelope<TData = Record<string, unknown>> = {
  scene: string;
  scopeKey: string;
  user: BootstrapUser;
  demo: boolean;
  smsMock: boolean;
  data: TData;
};

/** 兼容旧版 /api/session 扁平结构（供理发商家工作台使用） */
export type Session = {
  user: BootstrapUser;
  shop: ShopInfo & { intro: string; banners: { kind: "style" | "shop"; img: string; styleId?: string; title?: string }[] };
  featuredStyles: StyleItem[];
  totalStyles: number;
  isOwner: boolean;
  active: BookingView | null;
  demo: boolean;
  smsMock: boolean;
};

export class ApiError extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}

export async function api<T>(url: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(url, {
    method: init?.method ?? (init?.body ? "POST" : "GET"),
    headers: init?.body ? { "content-type": "application/json" } : undefined,
    body: init?.body ? JSON.stringify(init.body) : undefined,
    cache: "no-store",
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(json.error ?? "error", json.message ?? "网络开小差了，请重试");
  return json as T;
}

/** 读取 /api/chat 的 NDJSON 流（支持多场景与作用域参数） */
export async function streamChat(
  body: { scene?: string; scope?: Record<string, string>; text?: string; action?: unknown },
  onEvent: (e: StreamEvent) => void,
) {
  const res = await fetch("/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok || !res.body) {
    const json = await res.json().catch(() => ({}));
    throw new ApiError(json.error ?? "error", json.message ?? "网络开小差了，请重试");
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (line) onEvent(JSON.parse(line) as StreamEvent);
    }
  }
}

export function uuid() {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}
