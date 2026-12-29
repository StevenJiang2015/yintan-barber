"use client";

import { useEffect, useRef, useState } from "react";
import { CalendarCheck2, CheckCircle2, Clock3, Loader2, MapPin, Phone, XCircle } from "lucide-react";
import { api, ApiError, uuid } from "@/components/api";
import type { CardHandlers } from "@/components/cards/types";
import type { BookingView, HaircutBootstrapData, HaircutCard as Card } from "../cards";
import type { ChatMessage } from "@/scenes/cards";

/** 预约确认卡：汇总 +（未绑定时）手机号验证码 + 隐私同意 →【确认预约】走确定性接口，不经过 AI */
export function ConfirmCard({ card, h }: { card: Extract<Card, { type: "booking_confirm" }>; h: CardHandlers }) {
  const s = card.summary;
  const needPhone = !h.bootstrap?.user.hasPhone;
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
      h.onCommitted(res.messages);
    } catch (e) {
      setState("idle");
      setError(e instanceof ApiError ? e.message : "提交失败，请重试");
      if (e instanceof ApiError && e.code === "slot_taken") h.sendText("换个时间");
    }
  }

  const row = (k: string, v?: string | number, highlight = false) =>
    v ? (
      <div className="flex items-start justify-between gap-3 py-1 text-sm">
        <span className="shrink-0 text-gray-500">{k}</span>
        <span className={`text-right tabular-nums ${highlight ? "font-bold text-teal-700" : "font-semibold text-gray-900"}`}>{v}</span>
      </div>
    ) : null;

  return (
    <div className="w-full max-w-[320px] overflow-hidden rounded-2xl border border-gray-200/80 bg-white shadow-sm">
      <div className="flex items-center justify-between border-b border-gray-100 bg-[#FAF8F5] px-4 py-3">
        <span className="flex items-center gap-1.5 text-sm font-bold text-gray-900">
          <CalendarCheck2 className="h-4 w-4 text-teal-700" />
          请确认预约信息
        </span>
        <span className="rounded-full bg-teal-50 px-2 py-0.5 text-[11px] font-medium text-teal-700">到店付</span>
      </div>

      <div className="p-4">
        <div className="space-y-0.5">
          {row("款式", s.styleTitle ? s.styleTitle : "到店再定")}
          {row("服务项目", s.serviceName)}
          {row("到店时间", s.startText)}
          {row("预计时长", s.durationMin ? `约 ${s.durationMin} 分钟` : undefined)}
          {row("到店人数", `${s.people} 人`)}
          {row("预计费用", s.priceText, true)}
          {row("备注", s.remark)}
        </div>
        <div className="mt-2.5 flex items-start gap-1.5 border-t border-dashed border-gray-200 pt-2.5 text-xs text-gray-500">
          <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gray-400" />
          <span>{s.address}</span>
        </div>

        {state === "done" ? (
          <div className="mt-3 rounded-xl bg-teal-50 py-2.5 text-center text-sm font-semibold text-teal-800">
            已提交，等待门店确认 ⏳
          </div>
        ) : expired ? (
          <div className="mt-3 rounded-xl bg-gray-100 py-2.5 text-center text-xs text-gray-500">
            确认卡已过期，请重新选择预约时间
          </div>
        ) : (
          <>
            {needPhone && (
              <div className="mt-3 space-y-2 border-t border-gray-100 pt-3">
                <input
                  value={phone}
                  onChange={(e) => setPhone(e.target.value.replace(/\D/g, "").slice(0, 11))}
                  inputMode="numeric"
                  placeholder="手机号（用于预约确认与提醒）"
                  className="min-h-11 w-full rounded-xl border border-gray-200 bg-gray-50/80 px-3 text-sm focus:border-teal-700 focus:bg-white focus:outline-none"
                />
                <div className="flex gap-2">
                  <input
                    value={code}
                    onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                    inputMode="numeric"
                    placeholder="验证码"
                    className="min-h-11 min-w-0 flex-1 rounded-xl border border-gray-200 bg-gray-50/80 px-3 text-sm focus:border-teal-700 focus:bg-white focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={sendCode}
                    disabled={countdown > 0 || phone.length !== 11}
                    className="min-h-11 shrink-0 cursor-pointer rounded-xl border border-teal-700/30 bg-teal-50 px-3 text-xs font-semibold text-teal-800 transition hover:bg-teal-100 disabled:cursor-not-allowed disabled:border-gray-200 disabled:bg-gray-100 disabled:text-gray-400"
                  >
                    {countdown > 0 ? `${countdown}s` : "获取验证码"}
                  </button>
                </div>
                {h.bootstrap?.smsMock && <div className="text-[11px] text-gray-400">演示模式：验证码固定为 123456</div>}
              </div>
            )}
            <label className="mt-3 flex items-start gap-2 text-xs text-gray-600">
              <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} className="mt-0.5 h-4 w-4 accent-teal-700" />
              <span>
                同意
                <details className="inline">
                  <summary className="inline cursor-pointer font-medium text-teal-700">《隐私说明》</summary>
                  <span className="mt-1 block text-[11px] leading-relaxed text-gray-500">
                    手机号仅用于本次及后续预约的确认、提醒通知，不会用于营销或提供给第三方。对话记录保留 180 天。
                  </span>
                </details>
              </span>
            </label>
            {error && <div className="mt-2 text-xs text-red-600">{error}</div>}
            <div className="mt-3 grid grid-cols-[1fr_2fr] gap-2">
              <button
                type="button"
                onClick={() => h.sendText("我想改一下")}
                disabled={state === "submitting"}
                className="min-h-11 cursor-pointer rounded-xl border border-gray-200 bg-white text-sm font-medium text-gray-700 hover:bg-gray-50"
              >
                改一下
              </button>
              <button
                type="button"
                onClick={submit}
                disabled={state === "submitting" || (needPhone && (phone.length !== 11 || code.length !== 6))}
                className="flex min-h-11 cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-teal-700 text-sm font-semibold text-white shadow-xs transition hover:bg-teal-800 active:scale-[0.98] disabled:cursor-not-allowed disabled:bg-gray-200 disabled:text-gray-400"
              >
                {state === "submitting" ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    提交中…
                  </>
                ) : (
                  "确认预约"
                )}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

const STATUS_COLOR: Record<BookingView["status"], string> = {
  PENDING: "bg-amber-50 text-amber-800 border border-amber-200/80",
  CONFIRMED: "bg-teal-50 text-teal-800 border border-teal-200/80",
  COMPLETED: "bg-emerald-50 text-emerald-800 border border-emerald-200/80",
  REJECTED: "bg-red-50 text-red-700 border border-red-200/80",
  EXPIRED: "bg-gray-100 text-gray-600",
  CANCELLED: "bg-gray-100 text-gray-500",
  NO_SHOW: "bg-gray-100 text-gray-500",
};

export function StatusPill({ b }: { b: BookingView }) {
  return <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_COLOR[b.status]}`}>{b.statusText}</span>;
}

const TICKET_META: Record<BookingView["status"], { headerBg: string; subHint: string; icon: "pending" | "confirmed" | "cancelled" }> = {
  PENDING: { headerBg: "bg-amber-600", subHint: "正在通知门店理发师接单确认…", icon: "pending" },
  CONFIRMED: { headerBg: "bg-teal-700", subHint: "到店报手机号或出示预约码即可", icon: "confirmed" },
  COMPLETED: { headerBg: "bg-emerald-700", subHint: "本次服务已完成，感谢光临", icon: "confirmed" },
  REJECTED: { headerBg: "bg-gray-500", subHint: "该时段暂不可约，可改约其他时间", icon: "cancelled" },
  EXPIRED: { headerBg: "bg-gray-500", subHint: "超时未确认，名额已释放", icon: "cancelled" },
  CANCELLED: { headerBg: "bg-gray-500", subHint: "预约已取消，名额已释放", icon: "cancelled" },
  NO_SHOW: { headerBg: "bg-gray-500", subHint: "未按时到店", icon: "cancelled" },
};

/** 预约凭证卡（用户视角）：顶部状态色条 + 完整明细 + 联系门店 / 取消 / 重新预约 */
export function BookingStatusCard({ card, h }: { card: Extract<Card, { type: "booking_status" }>; h: CardHandlers }) {
  const [b, setB] = useState(card.booking);
  const [error, setError] = useState("");
  const meta = TICKET_META[b.status];
  const bootstrap = h.bootstrap;
  const shop = (bootstrap?.data as HaircutBootstrapData | undefined)?.shop;
  const closed = b.status === "CANCELLED" || b.status === "REJECTED" || b.status === "EXPIRED";

  // 收到系统事件（如店家确认）后会话刷新，同步拉取最新状态，避免卡片停留在旧状态
  const bookingId = b.id;
  useEffect(() => {
    if (!bootstrap) return;
    let alive = true;
    api<{ booking: BookingView }>(`/api/bookings/${bookingId}`)
      .then((res) => alive && setB(res.booking))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [bootstrap, bookingId]);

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
    <div className="w-full max-w-[320px] overflow-hidden rounded-2xl border border-gray-200/80 bg-white shadow-sm">
      {/* 票据顶部状态条 */}
      <div className={`${meta.headerBg} px-4 py-3.5 text-white transition-colors duration-300`}>
        <div className="flex items-center justify-between text-xs text-white/95">
          <span className="inline-flex items-center gap-1 font-semibold">
            {meta.icon === "pending" && <Clock3 className="h-3.5 w-3.5" />}
            {meta.icon === "confirmed" && <CheckCircle2 className="h-3.5 w-3.5" />}
            {meta.icon === "cancelled" && <XCircle className="h-3.5 w-3.5" />}
            {b.statusText}
          </span>
          <span className="font-mono font-semibold tracking-wider tabular-nums">#{b.bookingNo}</span>
        </div>
        <p className="mt-1.5 text-lg font-bold tracking-tight tabular-nums">{b.startText}</p>
        <p className="mt-0.5 text-[11px] text-white/85">{meta.subHint}</p>
      </div>

      {/* 票据详情明细 */}
      <div className="space-y-2 p-4 text-sm">
        <div className="flex items-center justify-between gap-3">
          <span className="text-gray-500">服务项目</span>
          <span className="font-semibold text-gray-900">{b.styleTitle ? `${b.styleTitle} · ${b.serviceName}` : b.serviceName}</span>
        </div>
        <div className="flex items-center justify-between gap-3">
          <span className="text-gray-500">人数 / 时长</span>
          <span className="font-semibold text-gray-900 tabular-nums">
            {b.people} 人{b.durationMin ? ` · 约 ${b.durationMin} 分钟` : ""}
          </span>
        </div>
        <div className="flex items-center justify-between gap-3">
          <span className="text-gray-500">预计费用</span>
          <span className="font-bold text-teal-700 tabular-nums">{b.priceText} 起（到店付）</span>
        </div>
        {b.remark && (
          <div className="flex items-center justify-between gap-3">
            <span className="text-gray-500">备注</span>
            <span className="font-medium text-gray-700">{b.remark}</span>
          </div>
        )}

        {shop && (
          <div className="mt-2.5 flex items-start gap-1.5 border-t border-dashed border-gray-200 pt-2.5 text-xs text-gray-600">
            <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gray-400" />
            <span>
              {shop.name} · {shop.address}
            </span>
          </div>
        )}

        {error && <div className="text-xs text-red-600">{error}</div>}

        <div className="flex items-center gap-2 pt-2">
          {shop && (
            <a
              href={`tel:${shop.phone}`}
              className="flex min-h-10 flex-1 items-center justify-center gap-1.5 rounded-xl border border-gray-200 bg-gray-50 text-xs font-semibold text-gray-800 transition hover:bg-gray-100 active:scale-[0.98]"
            >
              <Phone className="h-3.5 w-3.5 text-teal-700" />
              联系门店
            </a>
          )}
          {b.canCancel && (
            <button
              type="button"
              onClick={cancel}
              className="min-h-10 flex-1 cursor-pointer rounded-xl border border-gray-200 bg-white text-xs font-semibold text-gray-600 transition hover:bg-gray-50 active:scale-[0.98]"
            >
              取消预约
            </button>
          )}
          {closed && (
            <button
              type="button"
              onClick={() => h.sendText("我要预约")}
              className="min-h-10 flex-1 cursor-pointer rounded-xl bg-teal-700 text-xs font-semibold text-white transition hover:bg-teal-800 active:scale-[0.98]"
            >
              重新预约
            </button>
          )}
        </div>
      </div>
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
    <div className="w-full max-w-[320px] rounded-2xl border border-gray-200/80 bg-white p-4 text-center shadow-sm">
      <div className="text-sm font-semibold text-gray-900">给「{card.title}」打个分吧</div>
      <div className="mt-2 flex justify-center gap-2 text-3xl">
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            type="button"
            disabled={done}
            onClick={() => rate(n)}
            aria-label={`${n} 星`}
            className={`cursor-pointer transition active:scale-90 ${n <= rating ? "text-amber-500" : "text-gray-300"}`}
          >
            ★
          </button>
        ))}
      </div>
      {done && <div className="mt-1.5 text-xs font-medium text-teal-700">感谢评价！</div>}
      {error && <div className="mt-1 text-xs text-red-600">{error}</div>}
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
    <div className="w-full max-w-[320px] rounded-2xl border border-gray-200/80 bg-white p-3.5 shadow-sm">
      <div className="text-xs leading-relaxed text-gray-600">顺便问一下，您住在哪个片区？（可选，方便后续提供上门等服务）</div>
      <div className="mt-2.5 flex flex-wrap gap-1.5">
        {card.options.map((o) => (
          <button
            key={o}
            type="button"
            disabled={!!picked}
            onClick={() => pick(o)}
            className={`cursor-pointer rounded-full border px-3 py-1 text-xs font-medium transition ${
              picked === o
                ? "border-teal-700 bg-teal-50 text-teal-800"
                : "border-gray-200 bg-[#FAF8F5] text-gray-700 hover:border-teal-600/50"
            } disabled:opacity-70`}
          >
            {o}
          </button>
        ))}
      </div>
    </div>
  );
}
