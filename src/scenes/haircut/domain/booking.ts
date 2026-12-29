import { randomInt } from "node:crypto";
import type { User } from "@/generated/prisma/client";
import { appendEventForUser } from "@/core/conversation";
import { db } from "@/core/db";
import { fail } from "@/core/http";
import { bindVerifiedPhone } from "@/core/phone";
import { fmtDateTime, fmtPrice, shDate, shParts } from "@/core/time";
import { runWorkflowTransition, type Actor } from "@/core/workflow";
import { HAIRCUT_SCENE_ID, type HaircutMessageCard } from "../cards";
import { AREA_OPTIONS, haircutWorkflow, MAX_ACTIVE_BOOKINGS, type BookingAction } from "../workflow";
import { checkDate, findFreeStylist, listFreeTimes, withinHours } from "./availability";
import { enqueueJob } from "./jobs";
import { getShop } from "./shop";
import { signProposal, verifyProposal, type ProposalPayload } from "./tokens";
import { bookingInclude, toBookingView } from "./view";

export { AREA_OPTIONS };
export type { Actor, BookingAction };

// ───────────────────────── 预约提案（AI 只能走到这一步） ─────────────────────────

export type Draft = { styleId?: string; date?: string; time?: string; people?: number; remark?: string; gender?: "male" | "female" };

/** 预约项目：选了款式用款式对应项目；“到店再定”时按性别取默认项目（Service.defaultFor） */
export async function resolveService(shopId: string, styleId?: string, gender?: string) {
  const style = styleId ? await db.style.findFirst({ where: { id: styleId, shopId, active: true }, include: { service: true } }) : null;
  if (style) return { style, service: style.service };
  const defaults = await db.service.findMany({ where: { shopId, active: true, defaultFor: { hasSome: [gender ?? "any", "any"] } } });
  const service = defaults.find((s) => gender && s.defaultFor.includes(gender)) ?? defaults.find((s) => s.defaultFor.includes("any"));
  return { style: null, service: service ?? (await db.service.findFirstOrThrow({ where: { shopId, active: true }, orderBy: { priceCents: "asc" } })) };
}

/** 根据对话草稿生成“预约确认卡”。不写预约表；返回签名令牌，用户点击确认后才真正创建。 */
export async function proposeBooking(
  user: User,
  draft: Draft,
  shopId?: string,
): Promise<{ ok: true; card: HaircutMessageCard; unitPriceCents: number; priceCents: number } | { ok: false; error: string }> {
  const shop = shopId ? await db.shop.findUnique({ where: { id: shopId } }) : await getShop();
  if (!shop) return { ok: false, error: "门店不存在" };
  const missing = [!draft.date && "日期", !draft.time && "时间", !draft.people && "人数"].filter(Boolean);
  if (missing.length) return { ok: false, error: `还缺少：${missing.join("、")}` };
  if (draft.people! < 1 || draft.people! > shop.maxPeople) return { ok: false, error: `人数需在 1-${shop.maxPeople} 之间` };
  const dateErr = checkDate(shop, draft.date!);
  if (dateErr) return { ok: false, error: dateErr };

  const { style, service } = await resolveService(shop.id, draft.styleId, draft.gender);
  const duration = service.durationMin * draft.people!;
  if (!withinHours(shop, draft.date!, draft.time!, duration)) return { ok: false, error: "该时间不在营业时间内" };
  const free = await listFreeTimes(shop, draft.date!, duration);
  if (!free.includes(draft.time!)) {
    const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
    const want = toMin(draft.time!);
    const nearest = [...free].sort((a, b) => Math.abs(toMin(a) - want) - Math.abs(toMin(b) - want)).slice(0, 4).sort();
    return { ok: false, error: nearest.length ? `${draft.time} 已约满，附近可约：${nearest.join("、")}` : "当天已约满，换一天吧" };
  }

  const startAt = shDate(draft.date!, draft.time!);
  const payload: ProposalPayload = {
    uid: user.id,
    shopId: shop.id,
    serviceId: service.id,
    styleId: style?.id,
    startAt: startAt.toISOString(),
    people: draft.people!,
    priceCents: service.priceCents * draft.people!,
    remark: draft.remark,
  };
  const token = await signProposal(payload);
  return {
    ok: true,
    unitPriceCents: service.priceCents,
    priceCents: payload.priceCents,
    card: {
      type: "booking_confirm",
      token,
      expiresAt: new Date(Date.now() + 10 * 60000).toISOString(),
      summary: {
        styleTitle: style?.title,
        serviceName: service.name,
        durationMin: duration,
        startText: fmtDateTime(startAt),
        people: draft.people!,
        priceText: `${fmtPrice(payload.priceCents)} 起`,
        address: shop.address,
        remark: draft.remark,
      },
    },
  };
}

// ───────────────────────── 创建预约（确定性接口，不经过 AI） ─────────────────────────

function newBookingNo(at: Date) {
  const p = shParts(at);
  return `YB${String(p.y).slice(2)}${String(p.m).padStart(2, "0")}${String(p.d).padStart(2, "0")}${randomInt(0, 36 ** 4).toString(36).toUpperCase().padStart(4, "0")}`;
}

function isOverlapError(e: unknown) {
  const text = `${e instanceof Error ? e.message : ""} ${JSON.stringify(e, Object.getOwnPropertyNames(e ?? {}))}`;
  return text.includes("booking_no_overlap") || text.includes("23P01");
}

export async function createBooking(input: { user: User; token: string; idempotencyKey: string; phone?: string; code?: string }) {
  const { user } = input;
  const existing = await db.booking.findUnique({ where: { idempotencyKey: input.idempotencyKey }, include: bookingInclude });
  if (existing) {
    if (existing.userId !== user.id) throw fail(409, "conflict", "请求冲突");
    return { booking: toBookingView(existing), messages: [] };
  }

  const p = await verifyProposal(input.token);
  if (!p || p.uid !== user.id) throw fail(400, "proposal_expired", "确认卡已过期，请重新说一下预约时间");
  const startAt = new Date(p.startAt);
  if (startAt.getTime() < Date.now()) throw fail(400, "past", "预约时间已过，请重新选择");

  const needPhone = !user.phone;
  if (needPhone && (!input.phone || !input.code)) throw fail(400, "need_phone", "请先验证手机号");

  const active = await db.booking.count({ where: { userId: user.id, status: { in: ["PENDING", "CONFIRMED"] }, startAt: { gt: new Date() } } });
  if (active >= MAX_ACTIVE_BOOKINGS) throw fail(409, "too_many", `最多同时保留 ${MAX_ACTIVE_BOOKINGS} 个进行中的预约`);

  // 严格以提案令牌中的 shopId 落库，并校验项目/款式归属同一门店（防止错店落库与跨店篡改）
  const shop = await db.shop.findUnique({ where: { id: p.shopId } });
  if (!shop) throw fail(400, "invalid_proposal", "预约门店不存在，请重新选择");
  if (p.people < 1 || p.people > shop.maxPeople) throw fail(400, "invalid_proposal", "预约人数超出门店限制");

  const service = await db.service.findUnique({ where: { id: p.serviceId } });
  if (!service || !service.active || service.shopId !== shop.id) {
    throw fail(400, "invalid_proposal", "预约项目与门店不匹配，请重新选择");
  }
  if (p.styleId) {
    const style = await db.style.findUnique({ where: { id: p.styleId } });
    if (!style || !style.active || style.shopId !== shop.id) {
      throw fail(400, "invalid_proposal", "预约款式与门店不匹配，请重新选择");
    }
  }
  const endAt = new Date(startAt.getTime() + service.durationMin * p.people * 60000);

  try {
    const booking = await db.$transaction(async (tx) => {
      if (needPhone) {
        await bindVerifiedPhone(tx, user.id, input.phone!, input.code!);
      }
      const stylistId = await findFreeStylist(tx, shop.id, startAt, endAt);
      if (!stylistId) throw fail(409, "slot_taken", "这个时段刚被约走了，换个时间吧");
      const b = await tx.booking.create({
        data: {
          bookingNo: newBookingNo(new Date()),
          userId: user.id,
          shopId: shop.id,
          stylistId,
          serviceId: p.serviceId,
          styleId: p.styleId,
          people: p.people,
          startAt,
          endAt,
          priceCents: p.priceCents,
          remark: p.remark,
          idempotencyKey: input.idempotencyKey,
          events: { create: { toStatus: "PENDING", actor: "user" } },
        },
        include: bookingInclude,
      });
      const now = Date.now();
      await enqueueJob(tx, "notify", { event: "merchant_new", bookingId: b.id });
      await enqueueJob(tx, "notify", { event: "user_submitted", bookingId: b.id });
      await enqueueJob(tx, "merchant_reminder", { bookingId: b.id }, new Date(now + 10 * 60000));
      await enqueueJob(tx, "expire_booking", { bookingId: b.id }, new Date(now + shop.confirmTimeoutMin * 60000));
      return b;
    });

    const view = toBookingView(booking);
    const msg = await appendEventForUser<HaircutMessageCard>(user.id, HAIRCUT_SCENE_ID, [
      { type: "notice", level: "info", refId: booking.id, text: `⏳ 预约已提交：${view.startText}，等待店家确认` },
      { type: "booking_status", booking: view },
      { type: "area", bookingId: booking.id, options: AREA_OPTIONS },
    ]);
    return { booking: view, messages: [msg] };
  } catch (e) {
    if (isOverlapError(e)) throw fail(409, "slot_taken", "这个时段刚被约走了，换个时间吧");
    throw e;
  }
}

// ───────────────────────── 状态机（规则与副作用位于 ../workflow.ts，事务编排由核心 runWorkflowTransition 负责） ─────────────────────────

export async function transition(bookingId: string, action: BookingAction, actor: Actor, opts: { reason?: string } = {}) {
  const updated = await runWorkflowTransition(haircutWorkflow, {
    action,
    actor,
    opts,
    notFoundMessage: "预约不存在",
    inTransaction: (fn) => db.$transaction(fn),
    async lockAndLoad(tx) {
      // 行锁：防止店家确认与超时任务同时修改同一预约
      await tx.$queryRaw`SELECT id FROM "Booking" WHERE id = ${bookingId} FOR UPDATE`;
      return tx.booking.findUnique({ where: { id: bookingId }, include: bookingInclude });
    },
    async persist(tx, fromStatus, toStatus, _current, o) {
      const next = await tx.booking.update({
        where: { id: bookingId },
        data: { status: toStatus, rejectReason: action === "reject" ? (o.reason ?? "该时段无法接待") : undefined },
        include: bookingInclude,
      });
      await tx.bookingEvent.create({ data: { bookingId, fromStatus, toStatus, actor, note: o.reason } });
      return next;
    },
  });
  return toBookingView(updated);
}
