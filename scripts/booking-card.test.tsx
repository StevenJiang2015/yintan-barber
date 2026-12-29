import assert from "node:assert/strict";
import test from "node:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type BookingView = import("../src/scenes/haircut/cards").BookingView;
type CardHandlers = import("../src/components/cards/types").CardHandlers;

const pending: BookingView = {
  id: "b1",
  bookingNo: "N1",
  status: "PENDING",
  statusText: "待确认",
  startText: "明天 10:00",
  startAt: new Date().toISOString(),
  people: 1,
  serviceName: "剪发",
  priceText: "¥50",
  reviewed: false,
  canCancel: true,
};
const confirmed: BookingView = { ...pending, status: "CONFIRMED", statusText: "已确认" };

// 回归：店主确认后，用户侧会话刷新，聊天里的预约卡片必须同步成“已确认”，不能停留在“待确认”
test("booking status card syncs to latest status when session refreshes", async () => {
  const { createElement, act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { BookingStatusCard } = await import("../src/scenes/haircut/ui/BookingCards");
  const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  let server = pending;
  const urls: string[] = [];
  globalThis.fetch = (async (url: string) => {
    urls.push(String(url));
    return new Response(JSON.stringify({ role: "user", booking: server }), { status: 200 });
  }) as typeof fetch;

  const card = { type: "booking_status" as const, booking: pending };
  const mk = (bootstrap: object) =>
    createElement(BookingStatusCard, { card, h: { bootstrap, refresh() {}, busy: false } as unknown as CardHandlers });
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);

  await act(async () => root.render(mk({ v: 1 })));
  await flush();
  assert.ok(el.textContent?.includes("待确认"));

  server = confirmed;
  await act(async () => root.render(mk({ v: 2 })));
  await flush();
  assert.ok(urls.every((u) => u === "/api/bookings/b1"));
  assert.ok(el.textContent?.includes("已确认"), el.textContent ?? "");
  assert.ok(!el.textContent?.includes("待确认"));

  await act(async () => root.unmount());
  await GlobalRegistrator.unregister();
});
