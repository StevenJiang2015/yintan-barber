"use client";

import { useState } from "react";
import { Calculator, Check, Copy, Phone, UserRoundCheck } from "lucide-react";
import type { CardHandlers } from "@/components/cards/types";
import type { RentalCard } from "../cards";

/** A（零改表版）：确定性购房成本 / 首付 / 月供 / 契税参考粗算卡 */
export function PurchaseCostQuoteCard({
  card,
  h,
}: {
  card: Extract<RentalCard, { type: "purchase_cost_quote" }>;
  h: CardHandlers;
}) {
  const q = card.quote;
  const isCash = q.loanType === "CASH";

  return (
    <div className="w-full max-w-[330px] overflow-hidden rounded-2xl border border-gray-200/80 bg-white shadow-sm">
      <div className="flex items-center justify-between border-b border-gray-100 bg-[#FAF8F5] px-4 py-2.5">
        <span className="inline-flex items-center gap-1.5 text-sm font-bold text-gray-900">
          <Calculator className="h-4 w-4 text-teal-700" />
          购房成本参考粗算
        </span>
        <span className="rounded-full bg-teal-50 px-2 py-0.5 text-[10px] font-medium text-teal-800">
          {q.firstHome ? "首套参考" : "二套参考"}
        </span>
      </div>

      <div className="space-y-2 p-4 text-xs">
        {card.propertyTitle && <div className="truncate font-semibold text-gray-800">{card.propertyTitle}</div>}

        <div className="grid grid-cols-2 gap-2 rounded-xl bg-[#FAF8F5] p-3">
          <div>
            <div className="text-[10px] text-gray-500">{isCash ? "房款总价" : `首付（${q.downPaymentPct}%）`}</div>
            <div className="mt-0.5 text-base font-bold text-gray-900 tabular-nums">{q.downPaymentWan} 万</div>
          </div>
          <div>
            <div className="text-[10px] text-gray-500">{isCash ? "预计契税" : "参考月供（等额本息）"}</div>
            <div className="mt-0.5 text-base font-bold text-teal-800 tabular-nums">
              {isCash ? `¥${q.deedTaxYuan.toLocaleString()}` : `¥${q.monthlyPaymentYuan.toLocaleString()}/月`}
            </div>
          </div>
        </div>

        <div className="space-y-1 text-[11px] text-gray-600 tabular-nums">
          <div className="flex justify-between">
            <span>挂牌总价{q.areaSqm ? `（${q.areaSqm}㎡）` : ""}</span>
            <span className="font-semibold text-gray-900">{q.listPriceWan} 万</span>
          </div>
          {!isCash && (
            <>
              <div className="flex justify-between">
                <span>{q.loanTypeLabel}（{q.loanYears} 年 · 年化 {q.annualRatePct}%）</span>
                <span className="font-semibold text-gray-900">{q.loanPrincipalWan} 万</span>
              </div>
              <div className="flex justify-between">
                <span>参考总利息</span>
                <span>{q.totalInterestWan} 万</span>
              </div>
            </>
          )}
          <div className="flex justify-between">
            <span>契税估算（{q.deedTaxRatePct}%）</span>
            <span>¥{q.deedTaxYuan.toLocaleString()}</span>
          </div>
          <div className="flex justify-between border-t border-gray-100 pt-1 font-semibold text-gray-900">
            <span>前期约需准备现金</span>
            <span className="text-teal-800">{q.cashNeededWan} 万</span>
          </div>
        </div>

        <p className="rounded-lg bg-amber-50/80 px-2.5 py-1.5 text-[10px] leading-relaxed text-amber-900">
          {q.disclaimer}
        </p>

        <div className="flex gap-2 pt-1">
          <button
            type="button"
            onClick={() => h.sendText("帮我联系顾问确认最新贷款利率和税费")}
            className="flex-1 cursor-pointer rounded-xl border border-teal-200 bg-teal-50 py-2 text-[11px] font-semibold text-teal-800 hover:bg-teal-100"
          >
            找顾问核实底价/税费
          </button>
        </div>
      </div>
    </div>
  );
}

/** A（零改表版）：敏感问题/议价/转人工顾问联系卡（一键拨号 + 一键复制微信号） */
export function AdvisorContactCard({
  card,
  h,
}: {
  card: Extract<RentalCard, { type: "advisor_contact" }>;
  h: CardHandlers;
}) {
  const [copiedWx, setCopiedWx] = useState(false);

  async function copyWechat() {
    if (!card.wechatId) return;
    try {
      await navigator.clipboard.writeText(card.wechatId);
      setCopiedWx(true);
      setTimeout(() => setCopiedWx(false), 2000);
    } catch {
      // 忽略剪贴板权限拒绝，微信号已明文显示
    }
  }

  return (
    <div className="w-full max-w-[330px] overflow-hidden rounded-2xl border border-teal-200/80 bg-white shadow-sm">
      <div className="flex items-center justify-between border-b border-teal-100 bg-teal-50/80 px-4 py-2.5">
        <span className="inline-flex items-center gap-1.5 text-sm font-bold text-teal-950">
          <UserRoundCheck className="h-4 w-4 text-teal-700" />
          联系本店专属顾问
        </span>
        <span className="truncate text-[10px] font-medium text-teal-800">{card.providerName}</span>
      </div>

      <div className="space-y-2.5 p-4 text-xs">
        {card.reason && <p className="leading-relaxed text-gray-700">{card.reason}</p>}
        {card.activeStaffNames && card.activeStaffNames.length > 0 && (
          <div className="text-[11px] text-gray-500">在线顾问：{card.activeStaffNames.join("、")}</div>
        )}

        <div className="flex flex-col gap-2">
          {card.phone && (
            <a
              href={`tel:${card.phone}`}
              className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-xl bg-teal-700 px-3 text-xs font-semibold text-white hover:bg-teal-800"
            >
              <Phone className="h-3.5 w-3.5" />
              拨打顾问电话：{card.phone}
            </a>
          )}
          {card.wechatId && (
            <button
              type="button"
              onClick={copyWechat}
              className="inline-flex min-h-10 cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-teal-200 bg-teal-50 px-3 text-xs font-semibold text-teal-900 hover:bg-teal-100"
            >
              {copiedWx ? <Check className="h-3.5 w-3.5 text-teal-700" /> : <Copy className="h-3.5 w-3.5" />}
              {copiedWx ? "已复制微信号" : `复制微信号：${card.wechatId}`}
            </button>
          )}
          {!card.phone && !card.wechatId && (
            <div className="rounded-xl bg-gray-50 px-3 py-2 text-[11px] text-gray-500">
              当前商户暂未登记直连电话或微信号，建议直接预约 30 分钟微信视频带看。
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={() => h.sendText("帮我预约微信视频带看")}
          className="w-full cursor-pointer rounded-xl border border-gray-200 bg-white py-2 text-[11px] font-medium text-gray-700 hover:bg-gray-50"
        >
          也可以直接约个时段（防撞档）
        </button>
      </div>
    </div>
  );
}
