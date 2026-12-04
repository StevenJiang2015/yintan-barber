"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import type { BookingView } from "@/scenes/cards";
import { api, ApiError, type Session } from "../api";
import { StatusPill } from "@/scenes/haircut/ui/BookingCards";

const REJECT_REASONS = ["该时段已满", "今天休息", "师傅不在"];

/**
 * 页面 1 的商家模式（不新增页面）：
 * - /?m=<预约ID>&t=<签名>：店家从模板消息/短信打开，一键确认/拒绝/完成
 * - /?m=list：已绑定店主查看待处理列表
 * - /?mb=<绑定令牌>：店主首次绑定
 */
export default function MerchantPanel({ bookingId, token, bindToken }: { bookingId: string | null; token: string | null; bindToken: string | null }) {
  const [session, setSession] = useState<Session | null>(null);
  const [selected, setSelected] = useState<string | null>(bookingId);
  const [booking, setBooking] = useState<BookingView | null>(null);
  const [list, setList] = useState<{ pending: BookingView[]; confirmed: BookingView[] } | null>(null);
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [rejecting, setRejecting] = useState(false);

  const load = useCallback(async () => {
    setError("");
    const s = await api<Session>("/api/session");
    setSession(s);
    if (s.isOwner) setList(await api("/api/merchant/bookings"));
    if (selected) {
      const res = await api<{ role: string; booking: BookingView }>(`/api/bookings/${selected}${token && selected === bookingId ? `?t=${encodeURIComponent(token)}` : ""}`);
      if (res.role !== "merchant") throw new ApiError("forbidden", "请使用店主微信打开商家链接");
      setBooking(res.booking);
    }
  }, [selected, token, bookingId]);

  useEffect(() => {
    (async () => {
      try {
        if (bindToken) {
          const r = await api<{ wechat: boolean }>("/api/merchant/bind", { body: { token: bindToken } });
          setMsg(r.wechat ? "✅ 绑定成功！新预约会通过微信通知你" : "✅ 绑定成功（当前非微信环境，请在微信中再打开一次绑定链接以接收微信通知）");
          window.history.replaceState(null, "", "/?m=list");
        }
        await load();
      } catch (e) {
        setError(e instanceof ApiError ? e.message : "加载失败");
      }
    })();
  }, [bindToken, load]);

  const sigFor = (id: string) => (id === bookingId ? (token ?? undefined) : undefined);

  async function act(action: "confirm" | "reject" | "complete" | "no_show", reason?: string) {
    if (!booking) return;
    setBusy(true);
    setError("");
    try {
      const res = await api<{ booking: BookingView }>(`/api/bookings/${booking.id}/action`, { body: { action, t: sigFor(booking.id), reason } });
      setBooking(res.booking);
      setRejecting(false);
      setMsg({ confirm: "已确认，已通知顾客 ✅", reject: "已婉拒，已通知顾客", complete: "已完成，已邀请顾客评价", no_show: "已标记未到店" }[action]);
      if (session?.isOwner) setList(await api("/api/merchant/bookings"));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "操作失败");
    } finally {
      setBusy(false);
    }
  }

  async function fastForward(step: "remind" | "complete" | "expire") {
    if (!booking) return;
    setBusy(true);
    try {
      await api("/api/demo/fastforward", { body: { bookingId: booking.id, step, t: sigFor(booking.id) } });
      setMsg({ remind: "⏩ 已发送到店提醒", complete: "⏩ 已自动完成并邀请评价", expire: "⏩ 已超时取消" }[step]);
      await load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "操作失败");
    } finally {
      setBusy(false);
    }
  }

  const b = booking;
  return (
    <div className="mx-auto min-h-dvh max-w-lg bg-gray-100">
      <header className="flex items-center justify-between bg-gray-900 px-4 py-3 text-white">
        <div className="font-semibold">🧑‍🔧 商家模式{session ? ` · ${session.shop.name}` : ""}</div>
        <Link href="/" className="text-sm text-amber-300">
          返回用户模式
        </Link>
      </header>

      {msg && <div className="mx-4 mt-3 rounded-lg bg-emerald-50 px-3 py-2 text-emerald-800">{msg}</div>}
      {error && <div className="mx-4 mt-3 rounded-lg bg-red-50 px-3 py-2 text-red-700">{error}</div>}

      {b && (
        <section className="m-4 rounded-xl bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-sm text-gray-400">预约号 {b.bookingNo}</span>
            <StatusPill b={b} />
          </div>
          <div className="mt-2 text-xl font-bold">{b.startText}</div>
          <div className="mt-2 space-y-1 text-[15px] text-gray-700">
            <div>
              {b.styleTitle ? `${b.styleTitle}（${b.serviceName}）` : b.serviceName} · {b.people} 人 · {b.priceText} 起
            </div>
            {b.customerPhone && (
              <div>
                顾客电话：
                <a className="text-amber-700 underline" href={`tel:${b.customerPhone}`}>
                  {b.customerPhone}
                </a>
              </div>
            )}
            {b.remark && <div>备注：{b.remark}</div>}
          </div>

          {b.status === "PENDING" && !rejecting && (
            <div className="mt-4 grid grid-cols-[1fr_2fr] gap-2">
              <button disabled={busy} onClick={() => setRejecting(true)} className="rounded-lg border border-gray-300 py-3">
                ❌ 拒绝
              </button>
              <button disabled={busy} onClick={() => act("confirm")} className="rounded-lg bg-emerald-600 py-3 font-semibold text-white disabled:opacity-60">
                ✅ 确认
              </button>
            </div>
          )}
          {rejecting && (
            <div className="mt-4">
              <div className="mb-2 text-sm text-gray-500">选择原因（会告知顾客）：</div>
              <div className="flex flex-wrap gap-2">
                {REJECT_REASONS.map((r) => (
                  <button key={r} disabled={busy} onClick={() => act("reject", r)} className="rounded-full border border-red-300 px-3 py-1.5 text-red-700">
                    {r}
                  </button>
                ))}
                <button onClick={() => setRejecting(false)} className="px-3 py-1.5 text-gray-500">
                  取消
                </button>
              </div>
            </div>
          )}
          {b.status === "CONFIRMED" && (
            <div className="mt-4 grid grid-cols-2 gap-2">
              <button disabled={busy} onClick={() => act("no_show")} className="rounded-lg border border-gray-300 py-3">
                未到店
              </button>
              <button disabled={busy} onClick={() => act("complete")} className="rounded-lg bg-gray-900 py-3 font-semibold text-white">
                已完成
              </button>
            </div>
          )}

          {session?.demo && (b.status === "PENDING" || b.status === "CONFIRMED") && (
            <div className="mt-4 border-t border-dashed border-gray-200 pt-3">
              <div className="mb-2 text-xs text-gray-400">演示快进（仅 DEMO_MODE）</div>
              <div className="flex flex-wrap gap-2 text-sm">
                {b.status === "PENDING" && (
                  <button disabled={busy} onClick={() => fastForward("expire")} className="rounded border border-gray-300 px-2 py-1">
                    ⏩ 超时过期
                  </button>
                )}
                {b.status === "CONFIRMED" && (
                  <>
                    <button disabled={busy} onClick={() => fastForward("remind")} className="rounded border border-gray-300 px-2 py-1">
                      ⏩ 发送到店提醒
                    </button>
                    <button disabled={busy} onClick={() => fastForward("complete")} className="rounded border border-gray-300 px-2 py-1">
                      ⏩ 自动完成
                    </button>
                  </>
                )}
              </div>
            </div>
          )}
        </section>
      )}

      {list && (
        <section className="m-4 space-y-4">
          {(
            [
              ["待确认", list.pending],
              ["已确认（今天起）", list.confirmed],
            ] as const
          ).map(([title, items]) => (
            <div key={title}>
              <div className="mb-2 font-semibold text-gray-700">
                {title}（{items.length}）
              </div>
              {items.length === 0 && <div className="text-sm text-gray-400">暂无</div>}
              <div className="space-y-2">
                {items.map((x) => (
                  <button key={x.id} onClick={() => setSelected(x.id)} className={`flex w-full items-center justify-between rounded-lg bg-white px-3 py-2.5 text-left shadow-sm ${selected === x.id ? "ring-2 ring-amber-500" : ""}`}>
                    <span>
                      {x.startText} · {x.people}人 · {x.styleTitle ?? x.serviceName}
                    </span>
                    <StatusPill b={x} />
                  </button>
                ))}
              </div>
            </div>
          ))}
        </section>
      )}

      {session && !session.isOwner && !b && !error && <div className="m-4 text-center text-gray-500">请通过预约通知中的链接进入，或先用绑定链接绑定店主身份。</div>}
    </div>
  );
}
