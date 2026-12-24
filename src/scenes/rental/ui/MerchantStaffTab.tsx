"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, Copy, Link2, Pencil, Plus, ShieldAlert, UserCheck, Users } from "lucide-react";
import { api, ApiError } from "@/components/api";
import type { StaffOpenHours, ViewingStaffView } from "../domain/staff";

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;

type StaffListPayload = {
  staff: ViewingStaffView[];
  role: "OWNER" | "STAFF";
  canManage: boolean;
  limit: number;
  planState: "ACTIVE" | "GRACE" | "LAPSED";
};

function summarizeHours(openHours: StaffOpenHours): string {
  const activeDays: number[] = [];
  let sample: [string, string] | null = null;
  let uniform = true;
  openHours.forEach((slot, idx) => {
    if (slot) {
      activeDays.push(idx);
      if (!sample) sample = slot;
      else if (sample[0] !== slot[0] || sample[1] !== slot[1]) uniform = false;
    }
  });
  if (activeDays.length === 0) return "全周休息";
  const range = sample ? `${sample[0]}–${sample[1]}` : "09:00–18:00";
  if (activeDays.length === 7 && uniform) return `每日 ${range}`;
  const restDays = WEEKDAYS.filter((_, i) => !openHours[i]);
  return `${range}${restDays.length ? `（${restDays.join("、")}休）` : ""}`;
}

function buildOpenHours(start: string, end: string, restDays: ReadonlySet<number>): StaffOpenHours {
  return WEEKDAYS.map((_, idx) => (restDays.has(idx) ? null : ([start, end] as [string, string])));
}

function extractFormHours(openHours: StaffOpenHours): { start: string; end: string; restDays: Set<number> } {
  const restDays = new Set<number>();
  let start = "09:00";
  let end = "18:00";
  let picked = false;
  openHours.forEach((slot, idx) => {
    if (!slot) {
      restDays.add(idx);
    } else if (!picked) {
      start = slot[0];
      end = slot[1];
      picked = true;
    }
  });
  return { start, end, restDays };
}

/** 商户工作台「顾问」Tab：管理 ViewingStaff（强校验套餐上限）+ OWNER 一键生成员工绑定链接 */
export default function MerchantStaffTab({
  providerId,
  onMutated,
}: {
  providerId: string;
  onMutated?: () => void;
}) {
  const [data, setData] = useState<StaffListPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");

  // 新增顾问表单
  const [newName, setNewName] = useState("");
  const [newStart, setNewStart] = useState("09:00");
  const [newEnd, setNewEnd] = useState("18:00");
  const [newRestDays, setNewRestDays] = useState<Set<number>>(() => new Set());

  // 行内编辑状态
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editStart, setEditStart] = useState("09:00");
  const [editEnd, setEditEnd] = useState("18:00");
  const [editRestDays, setEditRestDays] = useState<Set<number>>(() => new Set());

  // 员工邀请链接
  const [inviteUrl, setInviteUrl] = useState("");
  const [copiedInvite, setCopiedInvite] = useState(false);

  const loadStaff = useCallback(async () => {
    if (!providerId) return;
    setLoading(true);
    setError("");
    try {
      const res = await api<StaffListPayload>(`/api/rental/merchant/staff?providerId=${encodeURIComponent(providerId)}`);
      setData(res);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "加载顾问列表失败");
    } finally {
      setLoading(false);
    }
  }, [providerId]);

  useEffect(() => {
    let alive = true;
    (async () => {
      if (!providerId) return;
      try {
        const res = await api<StaffListPayload>(`/api/rental/merchant/staff?providerId=${encodeURIComponent(providerId)}`);
        if (alive) setData(res);
      } catch (e) {
        if (alive) setError(e instanceof ApiError ? e.message : "加载顾问列表失败");
      }
    })();
    return () => {
      alive = false;
    };
  }, [providerId]);

  function toggleDay(set: Set<number>, day: number): Set<number> {
    const next = new Set(set);
    if (next.has(day)) next.delete(day);
    else next.add(day);
    return next;
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!newName.trim() || !providerId) return;
    setBusy(true);
    setError("");
    setMsg("");
    try {
      await api("/api/rental/merchant/staff", {
        method: "POST",
        body: {
          providerId,
          name: newName.trim(),
          openHours: buildOpenHours(newStart, newEnd, newRestDays),
        },
      });
      setNewName("");
      setNewRestDays(new Set());
      setMsg("已新增带看顾问，看房时段池已自动扩容。");
      await loadStaff();
      onMutated?.();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "新增顾问失败");
    } finally {
      setBusy(false);
    }
  }

  function startEdit(s: ViewingStaffView) {
    const parsed = extractFormHours(s.openHours);
    setEditingId(s.id);
    setEditName(s.name);
    setEditStart(parsed.start);
    setEditEnd(parsed.end);
    setEditRestDays(parsed.restDays);
    setError("");
    setMsg("");
  }

  async function handleSaveEdit(staffId: string) {
    if (!editName.trim()) return;
    setBusy(true);
    setError("");
    setMsg("");
    try {
      await api(`/api/rental/merchant/staff/${staffId}`, {
        method: "PATCH",
        body: {
          name: editName.trim(),
          openHours: buildOpenHours(editStart, editEnd, editRestDays),
        },
      });
      setEditingId(null);
      setMsg("顾问资料与排班已更新。");
      await loadStaff();
      onMutated?.();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "更新顾问失败");
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleActive(s: ViewingStaffView) {
    setBusy(true);
    setError("");
    setMsg("");
    try {
      await api(`/api/rental/merchant/staff/${s.id}`, {
        method: "PATCH",
        body: { active: !s.active },
      });
      setMsg(s.active ? `已暂停顾问「${s.name}」的看房排班。` : `已恢复顾问「${s.name}」接单排班。`);
      await loadStaff();
      onMutated?.();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "切换状态失败");
    } finally {
      setBusy(false);
    }
  }

  async function handleGenerateInvite(staff?: Pick<ViewingStaffView, "id" | "name">) {
    if (!providerId) return;
    setBusy(true);
    setError("");
    setMsg("");
    try {
      const res = await api<{ url: string; path: string; expiresInDays: number; staffName?: string }>(
        "/api/rental/merchant/staff/invite",
        {
          method: "POST",
          body: { providerId, ...(staff ? { staffId: staff.id } : {}) },
        },
      );
      const fullUrl =
        typeof window !== "undefined" && window.location.origin ? `${window.location.origin}${res.path}` : res.url;
      setInviteUrl(fullUrl);
      setCopiedInvite(false);
      setMsg(
        staff
          ? `已生成「${staff.name}」专属绑定链接（${res.expiresInDays} 天有效），请转发给本人微信打开并完成关联。`
          : `已生成通用员工工作台绑定链接（${res.expiresInDays} 天有效），转发给同事在微信中打开即可入驻。`,
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "生成邀请链接失败");
    } finally {
      setBusy(false);
    }
  }

  async function copyInvite() {
    if (!inviteUrl) return;
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopiedInvite(true);
      setTimeout(() => setCopiedInvite(false), 2000);
    } catch {
      setMsg("请长按上方链接手动复制");
    }
  }

  const activeCount = (data?.staff ?? []).filter((s) => s.active).length;
  const canManage = data?.canManage ?? false;

  return (
    <section className="m-4 space-y-4">
      {msg && (
        <div className="rounded-xl border border-teal-200/80 bg-teal-50 px-3.5 py-2.5 text-xs text-teal-900">{msg}</div>
      )}
      {error && (
        <div className="rounded-xl border border-red-200/80 bg-red-50 px-3.5 py-2.5 text-xs text-red-700">{error}</div>
      )}

      {!canManage && data && (
        <div className="flex items-start gap-2 rounded-xl border border-amber-200/80 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
          <span>当前为员工（STAFF）权限，仅店长（OWNER）可增删改带看顾问或生成员工绑定链接。</span>
        </div>
      )}

      {/* OWNER 新增顾问表单 */}
      {canManage && (
        <form onSubmit={handleCreate} className="space-y-3 rounded-2xl border border-gray-200/80 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-sm font-bold text-gray-900">
              <Plus className="h-4 w-4 text-teal-700" />
              新增带看顾问
            </div>
            <span className="rounded-full bg-gray-100 px-2 py-0.5 text-[11px] font-medium text-gray-600 tabular-nums">
              在岗 {activeCount}/{data?.limit ?? 2}
            </span>
          </div>
          <p className="text-[11px] text-gray-500">
            每位在岗顾问拥有独立看房排班池，可同时承接多组客户的实地/视频带看。
          </p>

          <div>
            <label className="mb-1 block text-xs font-medium text-gray-700">顾问称呼</label>
            <input
              type="text"
              required
              maxLength={32}
              placeholder="例如：张姐 / 王经理"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              className="w-full rounded-xl border border-gray-200 bg-[#FAF8F5] px-3 py-2 text-xs focus:border-teal-600 focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="mb-1 block text-xs font-medium text-gray-700">每日开始</label>
              <input
                type="time"
                value={newStart}
                onChange={(e) => setNewStart(e.target.value)}
                className="w-full rounded-xl border border-gray-200 bg-[#FAF8F5] px-2.5 py-2 text-xs tabular-nums focus:border-teal-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-gray-700">每日结束</label>
              <input
                type="time"
                value={newEnd}
                onChange={(e) => setNewEnd(e.target.value)}
                className="w-full rounded-xl border border-gray-200 bg-[#FAF8F5] px-2.5 py-2 text-xs tabular-nums focus:border-teal-600 focus:outline-none"
              />
            </div>
          </div>

          <div>
            <div className="mb-1 text-xs font-medium text-gray-700">每周休息日（点击切换，不选则全年无休）</div>
            <div className="grid grid-cols-7 gap-1">
              {WEEKDAYS.map((label, idx) => {
                const isRest = newRestDays.has(idx);
                return (
                  <button
                    key={label}
                    type="button"
                    onClick={() => setNewRestDays((prev) => toggleDay(prev, idx))}
                    className={`cursor-pointer rounded-lg border py-1 text-[11px] font-medium transition ${
                      isRest
                        ? "border-amber-300 bg-amber-50 text-amber-800"
                        : "border-gray-200 bg-white text-gray-600 hover:border-teal-200"
                    }`}
                  >
                    {label.slice(1)}
                  </button>
                );
              })}
            </div>
          </div>

          <button
            type="submit"
            disabled={busy || !newName.trim()}
            className="min-h-10 w-full cursor-pointer rounded-xl bg-teal-700 text-xs font-semibold text-white shadow-xs hover:bg-teal-800 disabled:opacity-50"
          >
            保存并启用顾问
          </button>
        </form>
      )}

      {/* OWNER 一键生成员工工作台绑定链接 */}
      {canManage && (
        <div className="space-y-2.5 rounded-2xl border border-gray-200/80 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-sm font-bold text-gray-900">
              <Link2 className="h-4 w-4 text-teal-700" />
              邀请同事加入工作台
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => handleGenerateInvite()}
              className="cursor-pointer rounded-full border border-teal-200 bg-teal-50 px-3 py-1 text-xs font-semibold text-teal-800 hover:bg-teal-100 disabled:opacity-50"
            >
              生成通用链接
            </button>
          </div>
          <p className="text-[11px] text-gray-500">
            新同事在微信里打开此链接即可自动绑定为本店员工（STAFF），同步接收新意向单通知并审批订单。
          </p>
          {inviteUrl && (
            <div className="flex items-center gap-2 rounded-xl border border-teal-200/70 bg-teal-50/50 p-2.5">
              <div className="min-w-0 flex-1 truncate font-mono text-[11px] text-teal-950">{inviteUrl}</div>
              <button
                type="button"
                onClick={copyInvite}
                className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg bg-teal-700 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-teal-800"
              >
                {copiedInvite ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                {copiedInvite ? "已复制" : "复制"}
              </button>
            </div>
          )}
        </div>
      )}

      {/* 顾问列表 */}
      <div>
        <div className="mb-2 flex items-center gap-1.5 text-xs font-bold text-gray-700">
          <Users className="h-3.5 w-3.5 text-gray-500" />
          本店带看顾问（{data?.staff.length ?? 0}）
        </div>
        {loading && !data ? (
          <div className="rounded-xl border border-dashed border-gray-200 bg-white/60 py-6 text-center text-xs text-gray-400">
            加载中…
          </div>
        ) : !data || data.staff.length === 0 ? (
          <div className="rounded-xl border border-dashed border-gray-200 bg-white/60 py-6 text-center text-xs text-gray-400">
            暂无带看顾问
          </div>
        ) : (
          <div className="space-y-2">
            {data.staff.map((s) => (
              <div
                key={s.id}
                className="rounded-xl border border-gray-200/80 bg-white px-3.5 py-3 shadow-2xs"
              >
                {editingId === s.id ? (
                  <div className="space-y-2.5">
                    <input
                      type="text"
                      maxLength={32}
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      className="w-full rounded-lg border border-gray-200 bg-[#FAF8F5] px-2.5 py-1.5 text-xs focus:border-teal-600 focus:outline-none"
                    />
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="time"
                        value={editStart}
                        onChange={(e) => setEditStart(e.target.value)}
                        className="rounded-lg border border-gray-200 bg-[#FAF8F5] px-2 py-1.5 text-xs tabular-nums"
                      />
                      <input
                        type="time"
                        value={editEnd}
                        onChange={(e) => setEditEnd(e.target.value)}
                        className="rounded-lg border border-gray-200 bg-[#FAF8F5] px-2 py-1.5 text-xs tabular-nums"
                      />
                    </div>
                    <div className="grid grid-cols-7 gap-1">
                      {WEEKDAYS.map((label, idx) => {
                        const isRest = editRestDays.has(idx);
                        return (
                          <button
                            key={label}
                            type="button"
                            onClick={() => setEditRestDays((prev) => toggleDay(prev, idx))}
                            className={`cursor-pointer rounded-md border py-1 text-[11px] font-medium ${
                              isRest
                                ? "border-amber-300 bg-amber-50 text-amber-800"
                                : "border-gray-200 bg-white text-gray-600"
                            }`}
                          >
                            {label.slice(1)}
                          </button>
                        );
                      })}
                    </div>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleSaveEdit(s.id)}
                        className="flex-1 cursor-pointer rounded-lg bg-teal-700 py-1.5 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
                      >
                        保存修改
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="cursor-pointer rounded-lg border border-gray-200 px-3 py-1.5 text-xs text-gray-600"
                      >
                        取消
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <UserCheck className={`h-3.5 w-3.5 shrink-0 ${s.active ? "text-teal-700" : "text-gray-400"}`} />
                        <span className="truncate text-xs font-bold text-gray-900">{s.name}</span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                            s.active ? "bg-teal-50 text-teal-800" : "bg-gray-100 text-gray-500"
                          }`}
                        >
                          {s.active ? "在岗" : "已停用"}
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                            s.memberId ? "bg-emerald-50 text-emerald-700" : "bg-gray-100 text-gray-500"
                          }`}
                        >
                          {s.memberId ? "已绑账号" : "未绑账号"}
                        </span>
                      </div>
                      <div className="mt-0.5 text-[11px] text-gray-500 tabular-nums">{summarizeHours(s.openHours)}</div>
                    </div>

                    {canManage && (
                      <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleGenerateInvite({ id: s.id, name: s.name })}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-teal-200 bg-teal-50 px-2 py-1.5 text-[11px] font-medium text-teal-800 hover:bg-teal-100 disabled:opacity-50"
                        >
                          <Link2 className="h-3 w-3" />
                          绑定
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => startEdit(s)}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-gray-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-gray-700 hover:bg-gray-50"
                        >
                          <Pencil className="h-3 w-3" />
                          排班
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleToggleActive(s)}
                          className={`cursor-pointer rounded-lg border px-2.5 py-1.5 text-[11px] font-medium disabled:opacity-50 ${
                            s.active
                              ? "border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100"
                              : "border-teal-200 bg-teal-50 text-teal-800 hover:bg-teal-100"
                          }`}
                        >
                          {s.active ? "停用" : "启用"}
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
