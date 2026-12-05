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
    <div className="min-h-dvh bg-[#EFECE6] text-[#1F2937]">
      <div className="mx-auto min-h-dvh max-w-md bg-[#FAF8F5] pb-8 shadow-[0_0_40px_rgba(0,0,0,0.06)]">
        <header className="sticky top-0 z-10 flex items-center justify-between border-b border-gray-200/80 bg-white/95 px-4 py-3 backdrop-blur-md">
          <div className="text-[15px] font-bold text-gray-900">商家工作台{session ? ` · ${session.shop.name}` : ""}</div>
          <Link href="/" className="rounded-full border border-teal-200 bg-teal-50 px-3 py-1 text-xs font-semibold text-teal-800 hover:bg-teal-100">
            返回用户模式
          </Link>
        </header>

        {msg && <div className="mx-4 mt-3 rounded-xl border border-teal-200/80 bg-teal-50 px-3.5 py-2.5 text-sm text-teal-900">{msg}</div>}
        {error && <div className="mx-4 mt-3 rounded-xl border border-red-200/80 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">{error}</div>}

        {b && (
          <section className="m-4 rounded-2xl border border-gray-200/80 bg-white p-4 shadow-sm">
            <div className="flex items-center justify-between">
              <span className="font-mono text-xs text-gray-400">#{b.bookingNo}</span>
              <StatusPill b={b} />
            </div>
            <div className="mt-2 text-lg font-bold text-gray-900 tabular-nums">{b.startText}</div>
            <div className="mt-2 space-y-1 text-sm text-gray-700">
              <div>
                {b.styleTitle ? `${b.styleTitle}（${b.serviceName}）` : b.serviceName} · {b.people} 人 · <span className="font-semibold text-teal-700">{b.priceText} 起</span>
              </div>
              {b.customerPhone && (
                <div>
                  顾客电话：
                  <a className="font-medium text-teal-700 underline" href={`tel:${b.customerPhone}`}>
                    {b.customerPhone}
                  </a>
                </div>
              )}
              {b.remark && <div>备注：{b.remark}</div>}
            </div>

            {b.status === "PENDING" && !rejecting && (
              <div className="mt-4 grid grid-cols-[1fr_2fr] gap-2">
                <button disabled={busy} onClick={() => setRejecting(true)} className="min-h-11 cursor-pointer rounded-xl border border-gray-200 bg-white text-sm font-medium text-gray-700 hover:bg-gray-50">
                  拒绝
                </button>
                <button disabled={busy} onClick={() => act("confirm")} className="min-h-11 cursor-pointer rounded-xl bg-teal-700 text-sm font-semibold text-white shadow-xs hover:bg-teal-800 disabled:opacity-60">
                  确认接单
                </button>
              </div>
            )}
            {rejecting && (
              <div className="mt-4">
                <div className="mb-2 text-xs text-gray-500">选择原因（会告知顾客）：</div>
                <div className="flex flex-wrap gap-2">
                  {REJECT_REASONS.map((r) => (
                    <button key={r} disabled={busy} onClick={() => act("reject", r)} className="cursor-pointer rounded-full border border-red-300 bg-red-50/50 px-3 py-1.5 text-xs font-medium text-red-700">
                      {r}
                    </button>
                  ))}
                  <button onClick={() => setRejecting(false)} className="cursor-pointer px-3 py-1.5 text-xs text-gray-500">
                    取消
                  </button>
                </div>
              </div>
            )}
            {b.status === "CONFIRMED" && (
              <div className="mt-4 grid grid-cols-2 gap-2">
                <button disabled={busy} onClick={() => act("no_show")} className="min-h-11 cursor-pointer rounded-xl border border-gray-200 bg-white text-sm font-medium text-gray-700 hover:bg-gray-50">
                  未到店
                </button>
                <button disabled={busy} onClick={() => act("complete")} className="min-h-11 cursor-pointer rounded-xl bg-teal-700 text-sm font-semibold text-white shadow-xs hover:bg-teal-800">
                  标记已完成
                </button>
              </div>
            )}

            {session?.demo && (b.status === "PENDING" || b.status === "CONFIRMED") && (
              <div className="mt-4 border-t border-dashed border-gray-200 pt-3">
                <div className="mb-2 text-[11px] text-gray-400">演示快进（仅 DEMO_MODE）</div>
                <div className="flex flex-wrap gap-2 text-xs">
                  {b.status === "PENDING" && (
                    <button disabled={busy} onClick={() => fastForward("expire")} className="cursor-pointer rounded-lg border border-gray-200 bg-gray-50 px-2.5 py-1.5 text-gray-700">
                      ⏩ 超时过期
                    </button>
                  )}
                  {b.status === "CONFIRMED" && (
                    <>
                      <button disabled={busy} onClick={() => fastForward("remind")} className="cursor-pointer rounded-lg border border-gray-200 bg-gray-50 px-2.5 py-1.5 text-gray-700">
                        ⏩ 发送到店提醒
                      </button>
                      <button disabled={busy} onClick={() => fastForward("complete")} className="cursor-pointer rounded-lg border border-gray-200 bg-gray-50 px-2.5 py-1.5 text-gray-700">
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
                <div className="mb-2 text-sm font-bold text-gray-800">
                  {title}（{items.length}）
                </div>
                {items.length === 0 && <div className="text-xs text-gray-400">暂无</div>}
                <div className="space-y-2">
                  {items.map((x) => (
                    <button
                      key={x.id}
                      onClick={() => setSelected(x.id)}
                      className={`flex w-full cursor-pointer items-center justify-between rounded-xl border bg-white px-3.5 py-3 text-left text-sm shadow-2xs transition ${
                        selected === x.id ? "border-teal-600 ring-2 ring-teal-500/20" : "border-gray-200/80"
                      }`}
                    >
                      <span className="truncate pr-2">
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

        {session && !session.isOwner && !b && !error && <div className="m-4 text-center text-sm text-gray-500">请通过预约通知中的链接进入，或先用绑定链接绑定店主身份。</div>}
      </div>
    </div>
  );
}
