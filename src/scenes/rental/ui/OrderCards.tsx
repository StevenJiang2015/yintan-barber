"use client";

import { useEffect, useRef, useState } from "react";
import { CalendarCheck2, CheckCircle2, Clock3, Loader2, Navigation, Phone, XCircle } from "lucide-react";
import { api, ApiError, uuid } from "@/components/api";
import type { CardHandlers } from "@/components/cards/types";
import { MapNavSheet } from "@/components/MapNavSheet";
import type { ChatMessage } from "@/scenes/cards";
import type { RentalCard, RentalOrderStatus, RentalOrderView } from "../cards";

/** 意向确认卡（看房预约 / 按天租房统一）：HMAC 签名确认 + 首次短信绑手机 → POST /api/rental/orders */
export function RentalConfirmCard({
  card,
  h,
}: {
  card: Extract<RentalCard, { type: "rental_confirm" }>;
  h: CardHandlers;
}) {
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
      const res = await api<{ order: RentalOrderView; messages: ChatMessage[] }>("/api/rental/orders", {
        body: { token: card.token, idempotencyKey: idemKey.current, agree, ...(needPhone ? { phone, code } : {}) },
      });
      setState("done");
      h.onCommitted(res.messages);
    } catch (e) {
      setState("idle");
      setError(e instanceof ApiError ? e.message : "提交失败，请重试");
      if (e instanceof ApiError && (e.code === "slot_taken" || e.code === "stay_taken")) {
        h.sendText("换个时间看看");
      }
    }
  }

  const row = (k: string, v?: string | number, highlight = false) =>
    v ? (
      <div className="flex items-start justify-between gap-3 py-1 text-xs">
        <span className="shrink-0 text-gray-500">{k}</span>
        <span className={`text-right tabular-nums ${highlight ? "font-bold text-teal-800" : "font-semibold text-gray-900"}`}>{v}</span>
      </div>
    ) : null;

  return (
    <div className="w-full max-w-[330px] overflow-hidden rounded-2xl border border-gray-200/80 bg-white shadow-sm">
      <div className="flex items-center justify-between border-b border-gray-100 bg-[#FAF8F5] px-4 py-3">
        <span className="flex items-center gap-1.5 text-sm font-bold text-gray-900">
          <CalendarCheck2 className="h-4 w-4 text-teal-700" />
          {card.kind === "VIEWING" ? "请确认看房预约" : "请确认租房意向单"}
        </span>
        <span className="rounded-full bg-teal-50 px-2 py-0.5 text-[10px] font-medium text-teal-700">
          {card.kind === "VIEWING" ? "免费带看" : "线下签约"}
        </span>
      </div>

      <div className="p-4">
        <div className="space-y-0.5">
          {row("房源", s.propertyTitle)}
          {row("小区", s.communityName)}
          {row("服务商户", s.providerName)}
          {row(card.kind === "VIEWING" ? "看房时间" : "入住日期", s.scheduleText)}
          {row("看房方式", s.modeText)}
          {row("人数", `${s.guests} 人`)}
          {row("估算总价", s.priceText, true)}
          {row("价格构成", s.priceDetail)}
          {row("参考押金", s.depositText)}
          {row("备注", s.remark)}
        </div>

        {s.utilityNote && (
          <p className="mt-2 border-t border-dashed border-gray-200 pt-2 text-[11px] text-gray-500">{s.utilityNote}</p>
        )}

        {state === "done" ? (
          <div className="mt-3 rounded-xl bg-teal-50 py-2.5 text-center text-sm font-semibold text-teal-800">
            已提交，等待商户顾问确认 ⏳
          </div>
        ) : expired ? (
          <div className="mt-3 rounded-xl bg-gray-100 py-2.5 text-center text-xs text-gray-500">
            确认卡已过期，请重新选择看房时段或入住日期
          </div>
        ) : (
          <>
            {needPhone && (
              <div className="mt-3 space-y-2 border-t border-gray-100 pt-3">
                <input
                  value={phone}
                  onChange={(e) => setPhone(e.target.value.replace(/\D/g, "").slice(0, 11))}
                  inputMode="numeric"
                  placeholder="手机号（用于顾问确认与联系带看）"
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
                    className="min-h-11 shrink-0 cursor-pointer rounded-xl border border-teal-700/30 bg-teal-50 px-3 text-xs font-semibold text-teal-800 disabled:border-gray-200 disabled:bg-gray-100 disabled:text-gray-400"
                  >
                    {countdown > 0 ? `${countdown}s` : "获取验证码"}
                  </button>
                </div>
                {h.bootstrap?.smsMock && <div className="text-[11px] text-gray-400">演示模式：验证码固定为 123456</div>}
              </div>
            )}

            <label className="mt-3 flex items-start gap-2 text-xs text-gray-600">
              <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} className="mt-0.5 h-4 w-4 accent-teal-700" />
              <span>同意将本次意向信息同步给对应服务商户用于确认与带看联系</span>
            </label>
            {error && <div className="mt-2 text-xs text-red-600">{error}</div>}
            <div className="mt-3 grid grid-cols-[1fr_2fr] gap-2">
              <button
                type="button"
                onClick={() => h.sendText("我想改一下条件")}
                disabled={state === "submitting"}
                className="min-h-11 cursor-pointer rounded-xl border border-gray-200 bg-white text-sm font-medium text-gray-700 hover:bg-gray-50"
              >
                改一下
              </button>
              <button
                type="button"
                onClick={submit}
                disabled={state === "submitting" || (needPhone && (phone.length !== 11 || code.length !== 6))}
                className="flex min-h-11 cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-teal-700 text-sm font-semibold text-white hover:bg-teal-800 disabled:cursor-not-allowed disabled:bg-gray-200 disabled:text-gray-400"
              >
                {state === "submitting" ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    提交中…
                  </>
                ) : (
                  "确认提交"
                )}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

const STATUS_STYLE: Record<RentalOrderStatus, { pill: string; header: string; hint: string; icon: "pending" | "ok" | "closed" }> = {
  PENDING: { pill: "bg-amber-50 text-amber-800 border border-amber-200", header: "bg-amber-600", hint: "已通知商户顾问确认，请保持电话畅通", icon: "pending" },
  CONFIRMED: { pill: "bg-teal-50 text-teal-800 border border-teal-200", header: "bg-teal-700", hint: "商户已确认，时段/房源已为您锁定", icon: "ok" },
  CHECKED_IN: { pill: "bg-emerald-50 text-emerald-800 border border-emerald-200", header: "bg-emerald-700", hint: "已办理入住，祝您生活愉快", icon: "ok" },
  COMPLETED: { pill: "bg-emerald-50 text-emerald-800 border border-emerald-200", header: "bg-emerald-700", hint: "服务已完成，如需继续看房或续租随时告诉我", icon: "ok" },
  REJECTED: { pill: "bg-red-50 text-red-700 border border-red-200", header: "bg-gray-500", hint: "商户暂无法承接，可换时间或其他房源", icon: "closed" },
  EXPIRED: { pill: "bg-gray-100 text-gray-600", header: "bg-gray-500", hint: "超时未确认已自动释放", icon: "closed" },
  CANCELLED: { pill: "bg-gray-100 text-gray-500", header: "bg-gray-500", hint: "意向单已取消，原档期已释放", icon: "closed" },
};

export function RentalStatusPill({ order }: { order: RentalOrderView }) {
  return (
    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium ${STATUS_STYLE[order.status].pill}`}>
      {order.statusText}
    </span>
  );
}

/** 电子凭证卡（会话刷新自动同步最新状态 + 取消操作 + 联系商户） */
export function RentalOrderStatusCard({
  card,
  h,
}: {
  card: Extract<RentalCard, { type: "rental_order_status" }>;
  h: CardHandlers;
}) {
  const [o, setO] = useState(card.order);
  const [navOpen, setNavOpen] = useState(false);
  const [error, setError] = useState("");
  const meta = STATUS_STYLE[o.status];
  const bootstrap = h.bootstrap;
  const orderId = o.id;

  useEffect(() => {
    if (!bootstrap) return;
    let alive = true;
    api<{ order: RentalOrderView }>(`/api/rental/orders/${orderId}`)
      .then((res) => alive && setO(res.order))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [bootstrap, orderId]);

  async function cancel() {
    if (!window.confirm(`确定取消意向单 #${o.orderNo} 吗？`)) return;
    setError("");
    try {
      const res = await api<{ order: RentalOrderView }>(`/api/rental/orders/${o.id}/action`, { body: { action: "cancel" } });
      setO(res.order);
      h.refresh();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "取消失败");
    }
  }

  return (
    <div className="w-full max-w-[330px] overflow-hidden rounded-2xl border border-gray-200/80 bg-white shadow-sm">
      <div className={`${meta.header} px-4 py-3 text-white`}>
        <div className="flex items-center justify-between text-xs">
          <span className="inline-flex items-center gap-1 font-semibold">
            {meta.icon === "pending" && <Clock3 className="h-3.5 w-3.5" />}
            {meta.icon === "ok" && <CheckCircle2 className="h-3.5 w-3.5" />}
            {meta.icon === "closed" && <XCircle className="h-3.5 w-3.5" />}
            {o.statusText}
          </span>
          <span className="font-mono font-semibold tabular-nums">#{o.orderNo}</span>
        </div>
        <p className="mt-1 text-sm font-bold leading-snug">{o.propertyTitle}</p>
        <p className="mt-0.5 text-[11px] text-white/85">{meta.hint}</p>
      </div>

      <div className="space-y-1.5 p-3.5 text-xs">
        <div className="flex justify-between gap-2">
          <span className="text-gray-500">{o.kind === "VIEWING" ? "看房安排" : "入住档期"}</span>
          <span className="text-right font-semibold text-gray-900 tabular-nums">{o.scheduleText}</span>
        </div>
        <div className="flex justify-between gap-2">
          <span className="text-gray-500">服务商户</span>
          <span className="font-medium text-gray-900">{o.providerName}</span>
        </div>
        {o.estPriceText && (
          <div className="flex justify-between gap-2">
            <span className="text-gray-500">估算总价</span>
            <span className="font-bold text-teal-800 tabular-nums">{o.estPriceText}</span>
          </div>
        )}
        {o.remark && (
          <div className="flex justify-between gap-2">
            <span className="shrink-0 text-gray-500">备注</span>
            <span className="text-right text-gray-700">{o.remark}</span>
          </div>
        )}
        {o.rejectReason && <p className="text-red-600">说明：{o.rejectReason}</p>}
        {error && <p className="text-red-600">{error}</p>}

        {o.canNavigate ? (
          <div className="space-y-1.5 pt-2">
            <div className={`grid gap-2 ${o.providerPhone ? "grid-cols-2" : "grid-cols-1"}`}>
              <button
                type="button"
                onClick={() => setNavOpen(true)}
                className="flex min-h-10 cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-teal-700 font-semibold text-white shadow-xs transition hover:bg-teal-800 active:scale-[0.98]"
              >
                <Navigation className="h-3.5 w-3.5" />
                一键导航
              </button>
              {o.providerPhone && (
                <a
                  href={`tel:${o.providerPhone}`}
                  className="flex min-h-10 items-center justify-center gap-1 rounded-xl border border-gray-200 bg-gray-50 font-semibold text-gray-700 hover:bg-gray-100"
                >
                  <Phone className="h-3.5 w-3.5" />
                  联系顾问
                </a>
              )}
            </div>
            {o.canCancel && (
              <button
                type="button"
                onClick={cancel}
                className="flex min-h-8 w-full cursor-pointer items-center justify-center rounded-lg text-[11px] font-medium text-gray-500 transition hover:bg-gray-50 hover:text-gray-700"
              >
                取消意向单
              </button>
            )}
          </div>
        ) : (
          <div className="flex gap-2 pt-2">
            {o.providerPhone && (
              <a
                href={`tel:${o.providerPhone}`}
                className="flex min-h-9 flex-1 items-center justify-center gap-1 rounded-xl border border-gray-200 bg-gray-50 font-semibold text-gray-700 hover:bg-gray-100"
              >
                <Phone className="h-3.5 w-3.5" />
                联系顾问
              </a>
            )}
            {o.canCancel && (
              <button
                type="button"
                onClick={cancel}
                className="min-h-9 flex-1 cursor-pointer rounded-xl border border-gray-200 bg-white font-semibold text-gray-600 hover:bg-gray-50"
              >
                取消意向单
              </button>
            )}
          </div>
        )}
      </div>
      {o.canNavigate && (
        <MapNavSheet
          open={navOpen}
          onClose={() => setNavOpen(false)}
          name={o.communityName}
          address={o.communityAddress ?? o.communityName}
          lat={o.communityLat}
          lng={o.communityLng}
        />
      )}
    </div>
  );
}
