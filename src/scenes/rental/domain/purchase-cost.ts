import type { ToolFacts } from "@/core/agent/tool";

// A（零改表版）：确定性购房成本 / 首付 / 月供 / 契税粗算（纯数学，零大模型心算幻觉）

export type LoanType = "COMMERCIAL" | "PROVIDENT" | "MIXED" | "CASH";

export type PurchaseCostInput = {
  listPriceWan: number;
  areaSqm?: number;
  firstHome?: boolean;
  loanType?: LoanType;
  downPaymentPct?: number;
  loanYears?: number;
  annualRatePct?: number;
};

export type PurchaseCostQuote = {
  listPriceWan: number;
  areaSqm?: number;
  firstHome: boolean;
  loanType: LoanType;
  loanTypeLabel: string;
  downPaymentPct: number;
  downPaymentWan: number;
  loanPrincipalWan: number;
  loanYears: number;
  annualRatePct: number;
  monthlyPaymentYuan: number;
  totalInterestWan: number;
  deedTaxRatePct: number;
  deedTaxYuan: number;
  cashNeededWan: number;
  disclaimer: string;
};

const LOAN_TYPE_LABELS: Readonly<Record<LoanType, string>> = {
  COMMERCIAL: "商业贷款",
  PROVIDENT: "公积金贷款",
  MIXED: "组合贷（按综合利率估算）",
  CASH: "全款",
};

const DEFAULT_RATES: Readonly<Record<LoanType, number>> = {
  COMMERCIAL: 3.2,
  PROVIDENT: 2.85,
  MIXED: 3.05,
  CASH: 0,
};

/**
 * 纯函数：等额本息月供与首付/契税参考粗算。
 * 契税按常见参考档位：≤140㎡ 首/二套 1%；>140㎡ 首套 1.5%、二套 2%。
 */
export function estimatePurchaseCost(input: PurchaseCostInput): PurchaseCostQuote {
  if (!Number.isFinite(input.listPriceWan) || input.listPriceWan <= 0) {
    throw new Error("房屋总价必须大于 0 万元");
  }
  const listPriceWan = Math.round(input.listPriceWan * 100) / 100;
  const areaSqm = input.areaSqm && Number.isFinite(input.areaSqm) && input.areaSqm > 0 ? input.areaSqm : undefined;
  const firstHome = input.firstHome ?? true;
  const loanType: LoanType = input.loanType ?? "COMMERCIAL";

  const defaultDownPct = loanType === "CASH" ? 100 : firstHome ? 20 : 25;
  const downPaymentPct =
    loanType === "CASH"
      ? 100
      : Math.min(90, Math.max(15, Math.round((input.downPaymentPct ?? defaultDownPct) * 10) / 10));
  const loanYears = loanType === "CASH" ? 0 : Math.min(30, Math.max(1, Math.round(input.loanYears ?? 20)));
  const annualRatePct =
    loanType === "CASH"
      ? 0
      : Math.min(10, Math.max(0.1, Math.round((input.annualRatePct ?? DEFAULT_RATES[loanType]) * 100) / 100));

  const totalYuan = listPriceWan * 10_000;
  const downPaymentYuan = Math.round((totalYuan * downPaymentPct) / 100);
  const loanPrincipalYuan = Math.max(0, totalYuan - downPaymentYuan);

  let monthlyPaymentYuan = 0;
  let totalInterestYuan = 0;
  if (loanPrincipalYuan > 0 && loanYears > 0) {
    const months = loanYears * 12;
    const monthlyRate = annualRatePct / 100 / 12;
    const factor = (1 + monthlyRate) ** months;
    monthlyPaymentYuan = Math.round((loanPrincipalYuan * monthlyRate * factor) / (factor - 1));
    totalInterestYuan = Math.max(0, monthlyPaymentYuan * months - loanPrincipalYuan);
  }

  // 契税参考档位（不含中介费/维修基金/增值税等因盘而异项）
  let deedTaxRatePct = 1;
  if (areaSqm && areaSqm > 140) {
    deedTaxRatePct = firstHome ? 1.5 : 2;
  }
  const deedTaxYuan = Math.round((totalYuan * deedTaxRatePct) / 100);

  return {
    listPriceWan,
    areaSqm,
    firstHome,
    loanType,
    loanTypeLabel: LOAN_TYPE_LABELS[loanType],
    downPaymentPct,
    downPaymentWan: Math.round((downPaymentYuan / 10_000) * 100) / 100,
    loanPrincipalWan: Math.round((loanPrincipalYuan / 10_000) * 100) / 100,
    loanYears,
    annualRatePct,
    monthlyPaymentYuan,
    totalInterestWan: Math.round((totalInterestYuan / 10_000) * 100) / 100,
    deedTaxRatePct,
    deedTaxYuan,
    cashNeededWan: Math.round(((downPaymentYuan + deedTaxYuan) / 10_000) * 100) / 100,
    disclaimer: "按通用参考利率与契税档位粗算（不含中介费/个税等），仅供参考，具体以当地银行与税务窗口为准。",
  };
}

export function factsFromPurchaseCost(q: PurchaseCostQuote): ToolFacts {
  const amountsCents: number[] = [
    Math.round(q.listPriceWan * 10_000 * 100),
    Math.round(q.downPaymentWan * 10_000 * 100),
    Math.round(q.loanPrincipalWan * 10_000 * 100),
    Math.round(q.deedTaxYuan * 100),
    Math.round(q.cashNeededWan * 10_000 * 100),
  ];
  if (q.monthlyPaymentYuan > 0) amountsCents.push(Math.round(q.monthlyPaymentYuan * 100));
  if (q.totalInterestWan > 0) amountsCents.push(Math.round(q.totalInterestWan * 10_000 * 100));
  return { amountsCents };
}
