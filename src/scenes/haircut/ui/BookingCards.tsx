"use client";

import { useEffect, useRef, useState } from "react";
import { api, ApiError, uuid } from "@/components/api";
import type { CardHandlers } from "@/components/cards/types";
import type { BookingView, HaircutCard as Card } from "../cards";
import type { ChatMessage } from "@/scenes/cards";

/** 预约确认卡：汇总 +（未绑定时）手机号验证码 + 隐私同意 →【确认预约】走确定性接口，不经过 AI */
export function ConfirmCard({ card, h }: { card: Extract<Card, { type: "booking_confirm" }>; h: CardHandlers }) {
  const s = card.summary;
  const needPhone = !h.session?.user.hasPhone;
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [agree, setAgree] = useState(false);
  const [countdown, setCountdown] = useState(0);
  const [state, setState] = useState<"idle" | "submitting" | "done">("idle");
  const [error, setError] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const idemKey = useRef(uuid());
  const expired = now > new Date(card.expiresAt).getTime();

  useEffect(() => {
    const t = setInterval(() => {
      setNow(Date.now());
      setCountdown((c) => (c > 0 ? c - 1 : 0));
    }, 1000);
    return () => clearInterval(t);
  }, []);

  async function sendCode() {
    setError("");
    try {
      await api("/api/sms/send", { body: { phone } });
      setCountdown(60);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "发送失败");
    }
  }

  async function submit() {
    setError("");
    if (!agree) return setError("请先勾选同意隐私说明");
    setState("submitting");
    try {
      const res = await api<{ booking: BookingView; messages: ChatMessage[] }>("/api/bookings", {
        body: { token: card.token, idempotencyKey: idemKey.current, agree, ...(needPhone ? { phone, code } : {}) },
      });
      setState("done");
      h.onBooked(res.messages);
    } catch (e) {
      setState("idle");
      setError(e instanceof ApiError ? e.message : "提交失败，请重试");
      if (e instanceof ApiError && e.code === "slot_taken") h.onReply("换个时间");
    }
  }

  const row = (k: string, v?: string | number) =>
    v ? (
      <div className="flex justify-between gap-4 py-1">
        <span className="shrink-0 text-gray-500">{k}</span>
        <span className="text-right font-medium">{v}</span>
      </div>
    ) : null;

  return (
    <div className="rounded-xl bg-white p-4 shadow-sm">
      <div className="mb-2 text-lg font-semibold">📋 请确认预约</div>
      <div className="text-[15px]">
        {row("款式", s.styleTitle ? `${s.styleTitle}` : "到店再定")}
        {row("项目", s.serviceName)}
        {row("时间", s.startText)}
        {row("人数", `${s.people} 人`)}
        {row("价格", s.priceText)}
        {row("备注", s.remark)}
        {row("地址", s.address)}
      </div>

      {state === "done" ? (
        <div className="mt-3 rounded-lg bg-emerald-50 py-2 text-center text-emerald-700">已提交，等待店家确认 ⏳</div>
      ) : expired ? (
        <div className="mt-3 rounded-lg bg-gray-100 py-2 text-center text-gray-500">确认卡已过期，请重新说一下预约时间</div>
      ) : (
        <>
          {needPhone && (
            <div className="mt-3 space-y-2 border-t border-gray-100 pt-3">
              <input value={phone} onChange={(e) => setPhone(e.target.value.replace(/\D/g, "").slice(0, 11))} inputMode="numeric" placeholder="手机号（用于预约通知）" className="w-full rounded-lg border border-gray-300 px-3 py-2.5" />
              <div className="flex gap-2">
                <input value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} inputMode="numeric" placeholder="验证码" className="min-w-0 flex-1 rounded-lg border border-gray-300 px-3 py-2.5" />
                <button onClick={sendCode} disabled={countdown > 0 || phone.length !== 11} className="shrink-0 rounded-lg border border-gray-300 px-3 text-[15px] disabled:text-gray-400">
                  {countdown > 0 ? `${countdown}s` : "获取验证码"}
                </button>
              </div>
              {h.session?.smsMock && <div className="text-xs text-gray-400">演示模式：验证码固定为 123456</div>}
            </div>
          )}
          <label className="mt-3 flex items-start gap-2 text-sm text-gray-600">
            <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} className="mt-1 h-4 w-4" />
            <span>
              同意
              <details className="inline">
                <summary className="inline cursor-pointer text-amber-700">《隐私说明》</summary>
                <span className="mt-1 block text-xs text-gray-500">手机号仅用于本次及后续预约的确认、提醒通知，不会用于营销或提供给第三方。对话记录保留 180 天。</span>
              </details>
            </span>
          </label>
          {error && <div className="mt-2 text-sm text-red-600">{error}</div>}
          <div className="mt-3 grid grid-cols-[1fr_2fr] gap-2">
            <button onClick={() => h.onReply("我想改一下")} disabled={state === "submitting"} className="rounded-lg border border-gray-300 py-3">
              改一下
            </button>
            <button onClick={submit} disabled={state === "submitting" || (needPhone && (phone.length !== 11 || code.length !== 6))} className="rounded-lg bg-amber-600 py-3 font-semibold text-white disabled:bg-gray-300">
              {state === "submitting" ? "提交中…" : "✅ 确认预约"}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

const STATUS_COLOR: Record<BookingView["status"], string> = {
  PENDING: "bg-amber-100 text-amber-800",
  CONFIRMED: "bg-emerald-100 text-emerald-800",
  COMPLETED: "bg-gray-200 text-gray-700",
  REJECTED: "bg-red-100 text-red-700",
  EXPIRED: "bg-red-100 text-red-700",
  CANCELLED: "bg-gray-200 text-gray-500",
  NO_SHOW: "bg-gray-200 text-gray-500",
};

export function StatusPill({ b }: { b: BookingView }) {
  return <span className={`rounded px-2 py-0.5 text-sm ${STATUS_COLOR[b.status]}`}>{b.statusText}</span>;
}

/** 预约状态卡（用户视角），可取消 */
export function BookingStatusCard({ card, h }: { card: Extract<Card, { type: "booking_status" }>; h: CardHandlers }) {
  const [b, setB] = useState(card.booking);
  const [error, setError] = useState("");
  async function cancel() {
    if (!window.confirm(`确定取消 ${b.startText} 的预约吗？`)) return;
    try {
      const res = await api<{ booking: BookingView }>(`/api/bookings/${b.id}/action`, { body: { action: "cancel" } });
      setB(res.booking);
      h.refresh();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "取消失败");
    }
  }
  return (
    <div className="rounded-xl bg-white p-4 shadow-sm">
      <div className="flex items-center justify-between">
        <span className="text-sm text-gray-400">预约号 {b.bookingNo}</span>
        <StatusPill b={b} />
      </div>
      <div className="mt-2 font-semibold">{b.startText}</div>
      <div className="text-[15px] text-gray-600">
        {b.styleTitle ?? b.serviceName} · {b.people} 人 · {b.priceText} 起
      </div>
      {error && <div className="mt-2 text-sm text-red-600">{error}</div>}
      {b.canCancel && (
        <button onClick={cancel} className="mt-3 w-full rounded-lg border border-gray-300 py-2 text-gray-600">
          取消预约
        </button>
      )}
    </div>
  );
}

/** 评价卡：5 颗星一键打分（确定性写库），随后 AI 追问一句感受 */
export function ReviewCard({ card, h }: { card: Extract<Card, { type: "review" }>; h: CardHandlers }) {
  const [rating, setRating] = useState(0);
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");
  async function rate(n: number) {
    setRating(n);
    try {
      await api(`/api/bookings/${card.bookingId}/review`, { body: { rating: n } });
      setDone(true);
      h.refresh();
    } catch (e) {
      if (e instanceof ApiError && e.code === "reviewed") setDone(true);
      else setError(e instanceof ApiError ? e.message : "提交失败");
    }
  }
  return (
    <div className="rounded-xl bg-white p-4 text-center shadow-sm">
      <div className="font-semibold">给「{card.title}」打个分吧</div>
      <div className="mt-2 flex justify-center gap-2 text-3xl">
        {[1, 2, 3, 4, 5].map((n) => (
          <button key={n} disabled={done} onClick={() => rate(n)} aria-label={`${n} 星`} className={n <= rating ? "text-amber-500" : "text-gray-300"}>
            ★
          </button>
        ))}
      </div>
      {done && <div className="mt-1 text-sm text-gray-500">感谢评价！</div>}
      {error && <div className="mt-1 text-sm text-red-600">{error}</div>}
    </div>
  );
}

/** 居住片区（预约成功后可选，一键选择，不阻断流程） */
export function AreaCard({ card, h }: { card: Extract<Card, { type: "area" }>; h: CardHandlers }) {
  const [picked, setPicked] = useState<string>();
  async function pick(area: string) {
    setPicked(area);
    try {
      await api(`/api/bookings/${card.bookingId}`, { method: "PATCH", body: { area } });
      h.refresh();
    } catch {
      setPicked(undefined);
    }
  }
  return (
    <div className="rounded-xl bg-white p-3 shadow-sm">
      <div className="text-[15px] text-gray-600">顺便问一下，你住在哪个片区？（可选，方便以后提供上门等服务）</div>
      <div className="mt-2 flex flex-wrap gap-2">
        {card.options.map((o) => (
          <button key={o} disabled={!!picked} onClick={() => pick(o)} className={`rounded-full border px-3 py-1 text-sm ${picked === o ? "border-amber-600 bg-amber-50 text-amber-700" : "border-gray-300 text-gray-600"} disabled:opacity-70`}>
            {o}
          </button>
        ))}
      </div>
    </div>
  );
}
