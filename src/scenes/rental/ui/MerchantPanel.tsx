"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { BarChart3, CalendarOff, Check, ChevronRight, CheckCircle2, Copy, Eye, Lock, Phone, Sparkles, Trash2 } from "lucide-react";
import { api, ApiError } from "@/components/api";
import type {
  ManagedProviderSummary,
  RentalBlockView,
  RentalOrderView,
  RentalUnitOption,
} from "../cards";
import type { MerchantOverview } from "../domain/overview";
import MerchantPlanStrip from "./MerchantPlanStrip";
import MerchantPropertiesTab from "./MerchantPropertiesTab";
import MerchantReportsTab from "./MerchantReportsTab";
import MerchantStaffTab from "./MerchantStaffTab";
import { RentalStatusPill } from "./OrderCards";

export type MerchantTab = "orders" | "properties" | "blocks" | "staff" | "reports";

const REJECT_REASONS = [
  "该房源该日期已被预订",
  "该时段顾问已约满",
  "房源正在维护暂不可看",
  "请联系顾问另约时间",
];

type MerchantOrdersPayload = {
  providers: ManagedProviderSummary[];
  pending: RentalOrderView[];
  active: RentalOrderView[];
  history: RentalOrderView[];
};

type BlocksPayload = {
  units: RentalUnitOption[];
  blocks: RentalBlockView[];
};

function todayInputDate() {
  const now = new Date(Date.now() + 8 * 3600_000);
  return now.toISOString().slice(0, 10);
}

function addDaysInputDate(days: number) {
  const d = new Date(Date.now() + (8 * 3600 + days * 86400) * 1000);
  return d.toISOString().slice(0, 10);
}

/**
 * 房产商户移动工作台（挂载于 /rental 的 overlay 模式，不新增独立后台页）：
 * - /rental?mb=<绑定令牌>：零密码绑定为某商户 OWNER/STAFF
 * - /rental?m=<orderId>&t=<签名>：从通知链接直达单笔审批
 * - /rental?m=list | properties | drafts&d=<id> | blocks | staff：4 Tab 一体化管理
 */
export default function RentalMerchantPanel({
  orderId,
  token,
  bindToken,
  initialTab = "orders",
  initialDraftId = null,
}: {
  orderId: string | null;
  token: string | null;
  bindToken: string | null;
  initialTab?: MerchantTab;
  initialDraftId?: string | null;
}) {
  const [tab, setTab] = useState<Exclude<MerchantTab, "reports">>(
    initialTab === "reports" ? "orders" : initialTab,
  );
  const [showReports, setShowReports] = useState(initialTab === "reports");
  const [providers, setProviders] = useState<ManagedProviderSummary[]>([]);
  const [activeProviderId, setActiveProviderId] = useState<string>("");
  const [overview, setOverview] = useState<MerchantOverview | null>(null);
  const [ordersData, setOrdersData] = useState<MerchantOrdersPayload | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(orderId);
  const [order, setOrder] = useState<RentalOrderView | null>(null);
  const [revealedPhones, setRevealedPhones] = useState<Record<string, string>>({});
  const [copiedBriefingId, setCopiedBriefingId] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState(false);

  const [blocksData, setBlocksData] = useState<BlocksPayload | null>(null);
  const [blockUnitId, setBlockUnitId] = useState("");
  const [blockStart, setBlockStart] = useState(() => todayInputDate());
  const [blockEnd, setBlockEnd] = useState(() => addDaysInputDate(3));
  const [blockReason, setBlockReason] = useState("");
  const [confirmReleaseId, setConfirmReleaseId] = useState<string | null>(null);

  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const sigFor = (id: string) => (id === orderId ? (token ?? undefined) : undefined);

  const loadOrders = useCallback(async (providerFilter?: string) => {
    const qs = providerFilter ? `?providerId=${encodeURIComponent(providerFilter)}` : "";
    const res = await api<MerchantOrdersPayload>(`/api/rental/merchant/orders${qs}`);
    setOrdersData(res);
    setProviders(res.providers);
    setActiveProviderId((prev) => {
      if (providerFilter !== undefined) return providerFilter;
      if (prev && res.providers.some((p) => p.id === prev)) return prev;
      return res.providers.length === 1 ? res.providers[0].id : "";
    });
    return res;
  }, []);

  const scopedProviderId = activeProviderId || providers[0]?.id || "";

  const loadOverview = useCallback(async (providerId: string) => {
    if (!providerId) {
      setOverview(null);
      return;
    }
    try {
      const res = await api<{ overview: MerchantOverview }>(
        `/api/rental/merchant/overview?providerId=${encodeURIComponent(providerId)}`,
      );
      setOverview(res.overview);
    } catch {
      setOverview(null);
    }
  }, []);

  const loadSingleOrder = useCallback(
    async (id: string) => {
      const sig = id === orderId && token ? `?t=${encodeURIComponent(token)}` : "";
      const res = await api<{ role: string; order: RentalOrderView }>(`/api/rental/orders/${id}${sig}`);
      if (res.role !== "merchant") {
        throw new ApiError("forbidden", "请使用该房源所属商户账号打开商家链接");
      }
      setOrder(res.order);
    },
    [orderId, token],
  );

  const loadBlocks = useCallback(async (providerId: string) => {
    if (!providerId) return;
    const res = await api<BlocksPayload>(`/api/rental/blocks?providerId=${encodeURIComponent(providerId)}`);
    setBlocksData(res);
    setBlockUnitId((prev) => (prev && res.units.some((u) => u.id === prev) ? prev : (res.units[0]?.id ?? "")));
  }, []);

  // 初始化：确保会话存在 → 处理绑定令牌 → 加载单笔/列表
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        setError("");
        // 先调用 bootstrap 建立游客会话 Cookie（免去未登录 401）
        await api("/api/scenes/rental/bootstrap");

        if (bindToken) {
          const bound = await api<{
            provider: { id: string; name: string };
            role: string;
            staffName?: string;
            preservedOwner?: boolean;
            skippedStaffBind?: boolean;
            wechat: boolean;
          }>(
            "/api/rental/merchant/bind",
            { body: { token: bindToken } },
          );
          if (!alive) return;
          if (bound.preservedOwner && bound.skippedStaffBind) {
            setMsg(`当前账号已是「${bound.provider.name}」店长，未绑定为该员工；请让员工在自己的微信或浏览器无痕窗口打开此链接。`);
          } else {
            const roleLabel = bound.role === "OWNER" ? "店长" : "员工";
            const staffSuffix = bound.staffName ? `（已关联顾问：${bound.staffName}）` : "";
            const ownerNote = bound.preservedOwner ? "（已保留您的店长权限）" : "";
            setMsg(
              bound.wechat
                ? `已成功绑定为「${bound.provider.name}」${roleLabel}${staffSuffix}${ownerNote}，新意向单将同步通知您。`
                : `已成功绑定为「${bound.provider.name}」${roleLabel}${staffSuffix}${ownerNote}（非微信环境将采用站内列表管理）。`,
            );
          }
          window.history.replaceState(null, "", "/rental?m=list");
        }

        if (orderId) {
          await loadSingleOrder(orderId);
        }

        try {
          await loadOrders();
        } catch (e) {
          // 演示模式持单笔签名链接访问但尚未绑定商户时，允许仅看单笔卡片
          if (!orderId) throw e;
        }
      } catch (e) {
        if (!alive) return;
        setError(e instanceof ApiError ? e.message : "加载商家工作台失败");
      }
    })();
    return () => {
      alive = false;
    };
  }, [bindToken, orderId, loadOrders, loadSingleOrder]);

  // 顶部套餐与用量条随当前商户自动刷新
  useEffect(() => {
    if (!scopedProviderId) return;
    let alive = true;
    (async () => {
      try {
        const res = await api<{ overview: MerchantOverview }>(
          `/api/rental/merchant/overview?providerId=${encodeURIComponent(scopedProviderId)}`,
        );
        if (alive) setOverview(res.overview);
      } catch {
        if (alive) setOverview(null);
      }
    })();
    return () => {
      alive = false;
    };
  }, [scopedProviderId]);

  // 切换到锁档 Tab 或切换商户时加载套间与锁档
  useEffect(() => {
    if (tab !== "blocks" || !scopedProviderId) return;
    let alive = true;
    (async () => {
      try {
        const res = await api<BlocksPayload>(`/api/rental/blocks?providerId=${encodeURIComponent(scopedProviderId)}`);
        if (!alive) return;
        setBlocksData(res);
        setBlockUnitId((prev) => (prev && res.units.some((u) => u.id === prev) ? prev : (res.units[0]?.id ?? "")));
      } catch (e) {
        if (!alive) return;
        setError(e instanceof ApiError ? e.message : "加载锁档列表失败");
      }
    })();
    return () => {
      alive = false;
    };
  }, [tab, scopedProviderId]);

  async function selectOrder(item: RentalOrderView) {
    setSelectedId(item.id);
    setOrder(item);
    setRejecting(false);
    setError("");
  }

  async function switchProvider(providerId: string) {
    setActiveProviderId(providerId);
    setError("");
    try {
      await loadOrders(providerId);
      if (tab === "blocks") {
        const target = providerId || providers[0]?.id || "";
        if (target) await loadBlocks(target);
      }
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "切换商户失败");
    }
  }

  async function revealPhone(targetOrder: RentalOrderView) {
    setBusy(true);
    setError("");
    try {
      const res = await api<{ phone: string | null }>(`/api/rental/orders/${targetOrder.id}/phone`, {
        method: "POST",
        body: { token: sigFor(targetOrder.id) },
      });
      if (res.phone) {
        setRevealedPhones((prev) => ({ ...prev, [targetOrder.id]: res.phone! }));
      } else {
        setMsg("该客户尚未绑定手机号");
      }
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "查看号码失败");
    } finally {
      setBusy(false);
    }
  }

  async function actOrder(
    action: "confirm" | "reject" | "check_in" | "complete" | "cancel",
    rejectReason?: string,
  ) {
    if (!order) return;
    setBusy(true);
    setError("");
    try {
      const res = await api<{ order: RentalOrderView }>(`/api/rental/orders/${order.id}/action`, {
        method: "POST",
        body: {
          action,
          rejectReason,
          token: sigFor(order.id),
        },
      });
      setOrder(res.order);
      setRejecting(false);
      const labelMap: Record<typeof action, string> = {
        confirm: "已确认接单，已同步通知客户",
        reject: "已婉拒该意向单，已通知客户",
        check_in: "已办理入住登记",
        complete: "已标记完成",
        cancel: "已取消该意向单",
      };
      setMsg(labelMap[action]);
      if (providers.length > 0) {
        await loadOrders(activeProviderId || undefined);
      }
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "操作失败");
      if (e instanceof ApiError && e.code === "bad_state") {
        // 状态已被后台任务或其他端推进时，自动同步最新订单与列表，避免继续停留在过期按钮
        try {
          if (providers.length > 0) {
            const refreshed = await loadOrders(activeProviderId || undefined);
            const all = [...refreshed.pending, ...refreshed.active, ...refreshed.history];
            const latest = all.find((x) => x.id === order.id);
            if (latest) setOrder(latest);
          } else {
            await loadSingleOrder(order.id);
          }
        } catch {
          // 忽略静默刷新失败，保留原始 409 错误提示
        }
      }
    } finally {
      setBusy(false);
    }
  }

  async function createBlock(e: React.FormEvent) {
    e.preventDefault();
    if (!scopedProviderId || !blockUnitId) return;
    setBusy(true);
    setError("");
    setMsg("");
    try {
      await api("/api/rental/blocks", {
        method: "POST",
        body: {
          providerId: scopedProviderId,
          unitId: blockUnitId,
          startDate: blockStart,
          endDate: blockEnd,
          reason: blockReason.trim() || undefined,
        },
      });
      setBlockReason("");
      setMsg("已锁定该套间档期，线上自动避让该日期段。");
      await loadBlocks(scopedProviderId);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "创建锁档失败");
    } finally {
      setBusy(false);
    }
  }

  async function releaseBlock(blockId: string) {
    setBusy(true);
    setError("");
    try {
      await api(`/api/rental/blocks/${blockId}`, { method: "DELETE" });
      setMsg("已释放该线下锁档。");
      if (scopedProviderId) await loadBlocks(scopedProviderId);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "释放锁档失败");
    } finally {
      setBusy(false);
    }
  }

  const currentProvider = providers.find((p) => p.id === (tab === "orders" ? activeProviderId : scopedProviderId));
  const scopedProvider = providers.find((p) => p.id === scopedProviderId);
  const isOwner = scopedProvider?.role === "OWNER";
  const reportsVisible = showReports && (isOwner || providers.length === 0);
  const fullPhone = order ? revealedPhones[order.id] : undefined;

  return (
    <div className="min-h-dvh bg-[#EFECE6] text-[#1F2937]">
      <div className="mx-auto min-h-dvh max-w-md bg-[#FAF8F5] pb-10 shadow-[0_0_40px_rgba(0,0,0,0.06)]">
        {/* 顶栏 */}
        <header className="sticky top-0 z-10 border-b border-gray-200/80 bg-white/95 px-4 py-3 backdrop-blur-md">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="truncate text-[15px] font-bold text-gray-900">
                  房产商家工作台{currentProvider ? ` · ${currentProvider.name}` : ""}
                </span>
                {scopedProvider && (
                  <span
                    className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                      scopedProvider.role === "OWNER"
                        ? "bg-teal-100 text-teal-800"
                        : "bg-gray-100 text-gray-700"
                    }`}
                  >
                    {scopedProvider.role === "OWNER" ? "店长" : "员工"}
                    {scopedProvider.staffName ? ` · ${scopedProvider.staffName}` : ""}
                  </span>
                )}
              </div>
              {providers.length > 0 && (
                <div className="text-[11px] text-gray-500">
                  待处理 {ordersData?.pending.length ?? 0} 单 · 进行中 {ordersData?.active.length ?? 0} 单
                </div>
              )}
            </div>
            <Link
              href="/rental"
              className="shrink-0 rounded-full border border-teal-200 bg-teal-50 px-3 py-1 text-xs font-semibold text-teal-800 hover:bg-teal-100"
            >
              返回找房
            </Link>
          </div>

          {/* 多商户切换器（当同一账号绑定 >= 2 家商户时展示） */}
          {providers.length > 1 && (
            <div className="no-scrollbar mt-2.5 flex gap-1.5 overflow-x-auto">
              {tab === "orders" && (
                <button
                  type="button"
                  onClick={() => switchProvider("")}
                  className={`shrink-0 cursor-pointer rounded-full border px-3 py-1 text-xs font-medium transition ${
                    activeProviderId === ""
                      ? "border-teal-700 bg-teal-700 text-white"
                      : "border-gray-200 bg-gray-50 text-gray-700 hover:border-teal-200"
                  }`}
                >
                  全部商户
                </button>
              )}
              {providers.map((p) => {
                const isSelected = (tab === "orders" ? activeProviderId : scopedProviderId) === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => switchProvider(p.id)}
                    className={`shrink-0 cursor-pointer rounded-full border px-3 py-1 text-xs font-medium transition ${
                      isSelected
                        ? "border-teal-700 bg-teal-700 text-white"
                        : "border-gray-200 bg-gray-50 text-gray-700 hover:border-teal-200"
                    }`}
                  >
                    {p.name}
                  </button>
                );
              })}
            </div>
          )}

          {/* 4 Tab 导航：订单 / 房源 / 锁档 / 顾问（保持不变；经营报表由独立入口进入） */}
          {providers.length > 0 && !reportsVisible && (
            <div className="mt-2.5 grid grid-cols-4 rounded-xl border border-gray-200/70 bg-[#FAF8F5] p-1">
              {(
                [
                  ["orders", `订单${ordersData?.pending.length ? `(${ordersData.pending.length})` : ""}`],
                  ["properties", `房源${overview?.pendingDrafts ? `(${overview.pendingDrafts})` : ""}`],
                  ["blocks", "锁档"],
                  ["staff", "顾问"],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setTab(key)}
                  className={`cursor-pointer rounded-lg py-1.5 text-xs font-semibold transition ${
                    tab === key ? "bg-teal-700 text-white shadow-2xs" : "text-gray-600 hover:text-gray-900"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          )}

          {providers.length > 0 && reportsVisible && (
            <div className="mt-2.5 flex items-center justify-between rounded-xl border border-teal-100 bg-teal-50/70 px-3 py-1.5">
              <span className="inline-flex items-center gap-1.5 text-xs font-bold text-teal-900">
                <BarChart3 className="h-3.5 w-3.5 text-teal-700" />
                经营报表 · 示例预览
              </span>
              <button
                type="button"
                onClick={() => setShowReports(false)}
                className="cursor-pointer rounded-full bg-white px-2.5 py-1 text-[11px] font-semibold text-teal-800 shadow-2xs hover:bg-teal-100/70"
              >
                返回工作台
              </button>
            </div>
          )}
        </header>

        {/* 顶部「套餐与用量条」（第 3 项：跨 Tab 常驻可见，点击展开详情） */}
        {providers.length > 0 && (
          <MerchantPlanStrip overview={scopedProviderId && overview?.providerId === scopedProviderId ? overview : null} />
        )}

        {/* 独立「经营报表」入口条（仅 OWNER 可见，避免挤占 4 Tab 导航） */}
        {providers.length > 0 && isOwner && !reportsVisible && (
          <div className="mx-4 mt-2">
            <button
              type="button"
              onClick={() => setShowReports(true)}
              className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl border border-teal-200/80 bg-white px-3 py-2 text-left text-xs shadow-2xs transition hover:border-teal-300 hover:bg-teal-50/50"
            >
              <span className="inline-flex min-w-0 items-center gap-2">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-teal-700 text-white">
                  <BarChart3 className="h-3.5 w-3.5" />
                </span>
                <span className="truncate font-bold text-gray-900">经营报表</span>
                <span className="shrink-0 rounded-full bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-800 ring-1 ring-amber-200/80">
                  示例预览 · 即将上线
                </span>
              </span>
              <ChevronRight className="h-4 w-4 shrink-0 text-teal-700" />
            </button>
          </div>
        )}

        {msg && (
          <div className="mx-4 mt-3 flex items-start gap-2 rounded-xl border border-teal-200/80 bg-teal-50 px-3.5 py-2.5 text-xs text-teal-900">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-teal-700" />
            <span>{msg}</span>
          </div>
        )}
        {error && (
          <div className="mx-4 mt-3 rounded-xl border border-red-200/80 bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
            {error}
          </div>
        )}

        {/* 独立视图：经营报表与 AI 问数（纯前端示例预览） */}
        {reportsVisible && (
          <MerchantReportsTab
            key={`${scopedProviderId || "default"}:${overview?.providerId === scopedProviderId ? overview.plan : "init"}`}
            defaultPlan={overview?.providerId === scopedProviderId ? overview.plan : "STANDARD"}
          />
        )}

        {/* Tab 1: 订单审批 */}
        {!reportsVisible && tab === "orders" && (
          <>
            {order && (
              <section className="m-4 rounded-2xl border border-gray-200/80 bg-white p-4 shadow-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs text-gray-400">#{order.orderNo}</span>
                  <RentalStatusPill order={order} />
                </div>

                <div className="mt-2 text-base font-bold text-gray-900">{order.propertyTitle}</div>
                <div className="mt-0.5 text-xs text-gray-500">
                  {order.communityName}
                  {order.unitLabel ? ` · 套间 ${order.unitLabel}` : ""} ·{" "}
                  {order.kind === "STAY" ? "按天租房" : "看房预约"}
                </div>

                <div className="mt-3 space-y-1.5 rounded-xl bg-[#FAF8F5] p-3 text-xs text-gray-700">
                  <div className="flex justify-between gap-2">
                    <span className="text-gray-500">时间</span>
                    <span className="font-semibold text-gray-900 tabular-nums">{order.scheduleText}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-gray-500">人数</span>
                    <span className="tabular-nums">{order.guests} 人</span>
                  </div>
                  {order.estPriceText && (
                    <div className="flex justify-between gap-2">
                      <span className="text-gray-500">参考总价</span>
                      <span className="font-semibold text-teal-800 tabular-nums">{order.estPriceText}</span>
                    </div>
                  )}
                  <div className="flex items-center justify-between gap-2 border-t border-gray-200/60 pt-2">
                    <span className="text-gray-500">客户电话</span>
                    {fullPhone ? (
                      <a
                        href={`tel:${fullPhone}`}
                        className="inline-flex items-center gap-1 font-semibold text-teal-700 underline tabular-nums"
                      >
                        <Phone className="h-3 w-3" />
                        {fullPhone}
                      </a>
                    ) : order.hasCustomerPhone ? (
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-gray-700 tabular-nums">
                          {order.customerPhoneMasked ?? "已绑定"}
                        </span>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => revealPhone(order)}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-teal-200 bg-teal-50 px-2 py-0.5 text-[11px] font-medium text-teal-800 hover:bg-teal-100 disabled:opacity-50"
                        >
                          <Eye className="h-3 w-3" />
                          查看完整号码
                        </button>
                      </div>
                    ) : (
                      <span className="text-gray-400">未留手机号</span>
                    )}
                  </div>
                  {order.remark && (
                    <div className="border-t border-gray-200/60 pt-1.5 text-gray-600">备注：{order.remark}</div>
                  )}
                  {order.rejectReason && (
                    <div className="text-red-700">婉拒原因：{order.rejectReason}</div>
                  )}
                </div>

                {/* P0-1: 客户 AI 跟进简报（仅商户视角下发，一键复制供首电/微信跟进） */}
                {order.aiBriefing && (
                  <div className="mt-3 rounded-xl border border-teal-200/80 bg-teal-50/60 p-3 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1 font-bold text-teal-950">
                        <Sparkles className="h-3.5 w-3.5 text-teal-700" />
                        AI 跟进简报
                      </span>
                      <button
                        type="button"
                        onClick={async () => {
                          const b = order.aiBriefing!;
                          const text = [
                            `【${b.tags.join(" / ")}】`,
                            b.summary,
                            `建议开场：${b.opener}`,
                          ].join("\n");
                          try {
                            await navigator.clipboard.writeText(text);
                            setCopiedBriefingId(order.id);
                            setTimeout(() => setCopiedBriefingId(null), 2000);
                          } catch {
                            setMsg(text);
                          }
                        }}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-teal-200 bg-white px-2 py-0.5 text-[10px] font-semibold text-teal-800 hover:bg-teal-50"
                      >
                        {copiedBriefingId === order.id ? (
                          <>
                            <Check className="h-3 w-3" />
                            已复制
                          </>
                        ) : (
                          <>
                            <Copy className="h-3 w-3" />
                            复制简报
                          </>
                        )}
                      </button>
                    </div>
                    {order.aiBriefing.tags.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1">
                        {order.aiBriefing.tags.map((tag) => (
                          <span
                            key={tag}
                            className="rounded-md bg-white px-1.5 py-0.5 text-[10px] font-medium text-teal-800 ring-1 ring-teal-200/70"
                          >
                            {tag}
                          </span>
                        ))}
                      </div>
                    )}
                    <p className="mt-2 leading-relaxed text-gray-800">{order.aiBriefing.summary}</p>
                    <p className="mt-1.5 rounded-lg bg-white/80 px-2.5 py-1.5 text-[11px] leading-relaxed text-teal-950">
                      <span className="font-semibold text-teal-800">建议开场：</span>
                      {order.aiBriefing.opener}
                    </p>
                  </div>
                )}

                {/* 状态操作按钮 */}
                {order.status === "PENDING" && !rejecting && (
                  <div className="mt-4 grid grid-cols-[1fr_2fr] gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setRejecting(true)}
                      className="min-h-11 cursor-pointer rounded-xl border border-gray-200 bg-white text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                    >
                      婉拒
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => actOrder("confirm")}
                      className="min-h-11 cursor-pointer rounded-xl bg-teal-700 text-sm font-semibold text-white shadow-xs hover:bg-teal-800 disabled:opacity-50"
                    >
                      确认接单
                    </button>
                  </div>
                )}

                {rejecting && (
                  <div className="mt-4">
                    <div className="mb-2 text-xs text-gray-500">选择婉拒原因（将同步告知客户）：</div>
                    <div className="flex flex-wrap gap-2">
                      {REJECT_REASONS.map((r) => (
                        <button
                          key={r}
                          type="button"
                          disabled={busy}
                          onClick={() => actOrder("reject", r)}
                          className="cursor-pointer rounded-full border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-100"
                        >
                          {r}
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => setRejecting(false)}
                        className="cursor-pointer px-3 py-1.5 text-xs text-gray-500"
                      >
                        取消
                      </button>
                    </div>
                  </div>
                )}

                {order.status === "CONFIRMED" && (
                  <div className="mt-4 grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => actOrder("cancel")}
                      className="min-h-11 cursor-pointer rounded-xl border border-gray-200 bg-white text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                    >
                      取消订单
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => actOrder(order.kind === "STAY" ? "check_in" : "complete")}
                      className="min-h-11 cursor-pointer rounded-xl bg-teal-700 text-sm font-semibold text-white shadow-xs hover:bg-teal-800 disabled:opacity-50"
                    >
                      {order.kind === "STAY" ? "办理入住" : "标记带看完成"}
                    </button>
                  </div>
                )}

                {order.status === "CHECKED_IN" && (
                  <div className="mt-4">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => actOrder("complete")}
                      className="min-h-11 w-full cursor-pointer rounded-xl bg-teal-700 text-sm font-semibold text-white shadow-xs hover:bg-teal-800 disabled:opacity-50"
                    >
                      标记退房完成
                    </button>
                  </div>
                )}
              </section>
            )}

            {ordersData && (
              <section className="m-4 space-y-4">
                {(
                  [
                    ["待确认", ordersData.pending],
                    ["进行中（已确认 / 已入住）", ordersData.active],
                    ["最近历史", ordersData.history],
                  ] as const
                ).map(([label, items]) => (
                  <div key={label}>
                    <div className="mb-2 text-xs font-bold text-gray-700">
                      {label}（{items.length}）
                    </div>
                    {items.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-gray-200 bg-white/60 py-3 text-center text-xs text-gray-400">
                        暂无记录
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {items.map((x) => (
                          <button
                            key={x.id}
                            type="button"
                            onClick={() => selectOrder(x)}
                            className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl border bg-white px-3.5 py-3 text-left shadow-2xs transition ${
                              selectedId === x.id
                                ? "border-teal-600 ring-2 ring-teal-500/20"
                                : "border-gray-200/80 hover:border-teal-200"
                            }`}
                          >
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-xs font-bold text-gray-900">
                                {x.propertyTitle}
                                {x.unitLabel ? `（${x.unitLabel}）` : ""}
                              </div>
                              <div className="mt-0.5 truncate text-[11px] text-gray-500 tabular-nums">
                                {x.scheduleText} · {x.guests}人
                                {x.customerPhoneMasked ? ` · ${x.customerPhoneMasked}` : ""}
                              </div>
                            </div>
                            <RentalStatusPill order={x} />
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </section>
            )}

            {!order && !ordersData && !error && (
              <div className="m-4 rounded-2xl border border-gray-200 bg-white p-6 text-center text-sm text-gray-500">
                请通过意向单通知链接进入，或使用管理员生成的绑定链接绑定房产商户身份。
              </div>
            )}
          </>
        )}

        {/* Tab 2: 房源与 AI 录房 */}
        {!reportsVisible && tab === "properties" && scopedProviderId && (
          <MerchantPropertiesTab
            key={scopedProviderId}
            providerId={scopedProviderId}
            initialDraftId={initialDraftId}
            onMutated={() => void loadOverview(scopedProviderId)}
          />
        )}

        {/* Tab 3: 线下锁档 */}
        {!reportsVisible && tab === "blocks" && (
          <section className="m-4 space-y-4">
            <form
              onSubmit={createBlock}
              className="space-y-3 rounded-2xl border border-gray-200/80 bg-white p-4 shadow-sm"
            >
              <div className="flex items-center gap-1.5 text-sm font-bold text-gray-900">
                <Lock className="h-4 w-4 text-teal-700" />
                新增线下占档
              </div>
              <p className="text-[11px] text-gray-500">
                线下已签长租或房东自住的日期段可在此一键锁档，AI 查房与线上订房将自动避开。
              </p>

              <div>
                <label className="mb-1 block text-xs font-medium text-gray-700">物理套间</label>
                <select
                  value={blockUnitId}
                  onChange={(e) => setBlockUnitId(e.target.value)}
                  className="w-full rounded-xl border border-gray-200 bg-[#FAF8F5] px-3 py-2 text-xs text-gray-900 focus:border-teal-600 focus:outline-none"
                >
                  {(blocksData?.units ?? []).map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.communityName} · {u.propertyTitle}（{u.unitLabel}）
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="mb-1 block text-xs font-medium text-gray-700">开始日期（含）</label>
                  <input
                    type="date"
                    required
                    value={blockStart}
                    onChange={(e) => setBlockStart(e.target.value)}
                    className="w-full rounded-xl border border-gray-200 bg-[#FAF8F5] px-2.5 py-2 text-xs tabular-nums focus:border-teal-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-gray-700">结束日期（退房日）</label>
                  <input
                    type="date"
                    required
                    value={blockEnd}
                    onChange={(e) => setBlockEnd(e.target.value)}
                    className="w-full rounded-xl border border-gray-200 bg-[#FAF8F5] px-2.5 py-2 text-xs tabular-nums focus:border-teal-600 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-gray-700">锁档原因（选填）</label>
                <input
                  type="text"
                  maxLength={80}
                  placeholder="例如：老客户线下续租 / 房东自住"
                  value={blockReason}
                  onChange={(e) => setBlockReason(e.target.value)}
                  className="w-full rounded-xl border border-gray-200 bg-[#FAF8F5] px-3 py-2 text-xs focus:border-teal-600 focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={busy || !blockUnitId}
                className="min-h-10 w-full cursor-pointer rounded-xl bg-teal-700 text-xs font-semibold text-white shadow-xs hover:bg-teal-800 disabled:opacity-50"
              >
                确认锁档
              </button>
            </form>

            <div>
              <div className="mb-2 flex items-center gap-1.5 text-xs font-bold text-gray-700">
                <CalendarOff className="h-3.5 w-3.5 text-gray-500" />
                当前及未来锁档（{blocksData?.blocks.length ?? 0}）
              </div>
              {!blocksData || blocksData.blocks.length === 0 ? (
                <div className="rounded-xl border border-dashed border-gray-200 bg-white/60 py-6 text-center text-xs text-gray-400">
                  暂无生效中的线下锁档
                </div>
              ) : (
                <div className="space-y-2">
                  {blocksData.blocks.map((b) => (
                    <div
                      key={b.id}
                      className="flex items-center justify-between gap-2 rounded-xl border border-gray-200/80 bg-white px-3.5 py-3 shadow-2xs"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-bold text-gray-900">
                          {b.propertyTitle}（{b.unitLabel}）
                        </div>
                        <div className="mt-0.5 text-[11px] font-medium text-teal-800 tabular-nums">
                          {b.startDate} → {b.endDate}
                        </div>
                        {b.reason && <div className="mt-0.5 text-[11px] text-gray-500">{b.reason}</div>}
                      </div>
                      {confirmReleaseId === b.id ? (
                        <div className="flex shrink-0 items-center gap-1.5">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              setConfirmReleaseId(null);
                              releaseBlock(b.id);
                            }}
                            className="cursor-pointer rounded-lg bg-red-600 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                          >
                            确认释放
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => setConfirmReleaseId(null)}
                            className="cursor-pointer rounded-lg border border-gray-200 bg-white px-2 py-1.5 text-[11px] text-gray-600 hover:bg-gray-50"
                          >
                            取消
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setConfirmReleaseId(b.id)}
                          className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1.5 text-[11px] font-medium text-red-700 hover:bg-red-100 disabled:opacity-50"
                        >
                          <Trash2 className="h-3 w-3" />
                          释放
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        )}

        {/* Tab 4: 带看顾问管理 */}
        {!reportsVisible && tab === "staff" && scopedProviderId && (
          <MerchantStaffTab
            key={scopedProviderId}
            providerId={scopedProviderId}
            onMutated={() => void loadOverview(scopedProviderId)}
          />
        )}
      </div>
    </div>
  );
}
