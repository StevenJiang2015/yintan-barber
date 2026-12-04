import { createHash, randomInt } from "node:crypto";
import { db } from "../db";
import { env } from "../env";
import { fail } from "../http";
import { enqueue, cancelBookingJobs } from "../jobs";
import { appendEventForUser } from "../conversation";
import { signToken, verifyToken, type ProposalPayload } from "../tokens";
import { fmtDateTime, fmtPrice, shDate, shParts } from "../time";
import type { Card } from "../cards";
import type { BookingStatus, Prisma, User } from "@/generated/prisma/client";
import { MOCK_SMS_CODE, sendVerifyCode } from "../adapters/sms";
import { checkDate, findFreeStylist, listFreeTimes, withinHours } from "./availability";
import { bookingInclude, toBookingView, type BookingWithRefs } from "./view";
import { getShop } from "../shop";

export const AREA_OPTIONS = ["银滩旅游度假区", "海阳所", "乳山市区", "暂不透露"];
const MAX_ACTIVE_BOOKINGS = 2;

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
export async function proposeBooking(user: User, draft: Draft): Promise<{ ok: true; card: Card } | { ok: false; error: string }> {
  const shop = await getShop();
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
    p: "proposal",
    uid: user.id,
    shopId: shop.id,
    serviceId: service.id,
    styleId: style?.id,
    startAt: startAt.toISOString(),
    people: draft.people!,
    priceCents: service.priceCents * draft.people!,
    remark: draft.remark,
  };
  const token = await signToken(payload, "10m");
  return {
    ok: true,
    card: {
      type: "booking_confirm",
      token,
      expiresAt: new Date(Date.now() + 10 * 60000).toISOString(),
      summary: {
        styleTitle: style?.title,
        serviceName: service.name,
        startText: fmtDateTime(startAt),
        people: draft.people!,
        priceText: `${fmtPrice(payload.priceCents)} 起`,
        address: shop.address,
        remark: draft.remark,
      },
    },
  };
}

// ───────────────────────── 手机验证码 ─────────────────────────

const hashCode = (phone: string, code: string) => createHash("sha256").update(`${phone}:${code}:${env().TOKEN_SECRET}`).digest("hex");

export async function sendSmsCode(phone: string) {
  const since = new Date(Date.now() - 24 * 3600 * 1000);
  const recent = await db.smsCode.findMany({ where: { phone, createdAt: { gt: since } }, orderBy: { createdAt: "desc" } });
  if (recent[0] && Date.now() - recent[0].createdAt.getTime() < 60000) throw fail(429, "too_fast", "验证码已发送，请 60 秒后再试");
  if (recent.length >= 5) throw fail(429, "too_many", "今天获取验证码次数过多");
  const code = env().SMS_MODE === "mock" ? MOCK_SMS_CODE : String(randomInt(100000, 1000000));
  await db.smsCode.create({ data: { phone, codeHash: hashCode(phone, code), expiresAt: new Date(Date.now() + 5 * 60000) } });
  await sendVerifyCode(phone, code);
  return { mock: env().SMS_MODE === "mock" };
}

async function verifySmsCode(tx: Prisma.TransactionClient, phone: string, code: string) {
  const row = await tx.smsCode.findFirst({ where: { phone, usedAt: null }, orderBy: { createdAt: "desc" } });
  if (!row || row.expiresAt < new Date()) throw fail(400, "code_expired", "验证码已过期，请重新获取");
  if (row.attempts >= 5) throw fail(400, "code_locked", "验证码错误次数过多，请重新获取");
  if (row.codeHash !== hashCode(phone, code)) {
    await db.smsCode.update({ where: { id: row.id }, data: { attempts: { increment: 1 } } });
    throw fail(400, "code_wrong", "验证码不正确");
  }
  await tx.smsCode.update({ where: { id: row.id }, data: { usedAt: new Date() } });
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

  const p = await verifyToken<ProposalPayload>(input.token, "proposal");
  if (!p || p.uid !== user.id) throw fail(400, "proposal_expired", "确认卡已过期，请重新说一下预约时间");
  const startAt = new Date(p.startAt);
  if (startAt.getTime() < Date.now()) throw fail(400, "past", "预约时间已过，请重新选择");

  const needPhone = !user.phone;
  if (needPhone && (!input.phone || !input.code)) throw fail(400, "need_phone", "请先验证手机号");

  const active = await db.booking.count({ where: { userId: user.id, status: { in: ["PENDING", "CONFIRMED"] }, startAt: { gt: new Date() } } });
  if (active >= MAX_ACTIVE_BOOKINGS) throw fail(409, "too_many", `最多同时保留 ${MAX_ACTIVE_BOOKINGS} 个进行中的预约`);

  const shop = await getShop();
  const service = await db.service.findUniqueOrThrow({ where: { id: p.serviceId } });
  const endAt = new Date(startAt.getTime() + service.durationMin * p.people * 60000);

  try {
    const booking = await db.$transaction(async (tx) => {
      if (needPhone) {
        await verifySmsCode(tx, input.phone!, input.code!);
        await tx.user.update({ where: { id: user.id }, data: { phone: input.phone } });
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
      await enqueue(tx, "notify", { event: "merchant_new", bookingId: b.id });
      await enqueue(tx, "notify", { event: "user_submitted", bookingId: b.id });
      await enqueue(tx, "merchant_reminder", { bookingId: b.id }, new Date(now + 10 * 60000));
      await enqueue(tx, "expire_booking", { bookingId: b.id }, new Date(now + shop.confirmTimeoutMin * 60000));
      return b;
    });

    const view = toBookingView(booking);
    const msg = await appendEventForUser(user.id, [
      { type: "notice", level: "info", bookingId: booking.id, text: `⏳ 预约已提交：${view.startText}，等待店家确认` },
      { type: "booking_status", booking: view },
      { type: "area", bookingId: booking.id, options: AREA_OPTIONS },
    ]);
    return { booking: view, messages: [msg] };
  } catch (e) {
    if (isOverlapError(e)) throw fail(409, "slot_taken", "这个时段刚被约走了，换个时间吧");
    throw e;
  }
}

// ───────────────────────── 状态机（所有状态变更只能经过这里） ─────────────────────────

export type BookingAction = "confirm" | "reject" | "cancel" | "complete" | "no_show" | "expire";
export type Actor = "user" | "merchant" | "system";

const RULES: Record<BookingAction, { from: BookingStatus[]; to: BookingStatus; actors: Actor[] }> = {
  confirm: { from: ["PENDING"], to: "CONFIRMED", actors: ["merchant"] },
  reject: { from: ["PENDING"], to: "REJECTED", actors: ["merchant"] },
  expire: { from: ["PENDING"], to: "EXPIRED", actors: ["system"] },
  cancel: { from: ["PENDING", "CONFIRMED"], to: "CANCELLED", actors: ["user"] },
  complete: { from: ["CONFIRMED"], to: "COMPLETED", actors: ["merchant", "system"] },
  no_show: { from: ["CONFIRMED"], to: "NO_SHOW", actors: ["merchant"] },
};

export async function transition(bookingId: string, action: BookingAction, actor: Actor, opts: { reason?: string } = {}) {
  const rule = RULES[action];
  if (!rule.actors.includes(actor)) throw fail(403, "forbidden", "无权执行该操作");

  const updated = await db.$transaction(async (tx) => {
    // 行锁：防止店家确认与超时任务同时修改同一预约
    await tx.$queryRaw`SELECT id FROM "Booking" WHERE id = ${bookingId} FOR UPDATE`;
    const b = await tx.booking.findUnique({ where: { id: bookingId }, include: bookingInclude });
    if (!b) throw fail(404, "not_found", "预约不存在");
    if (!rule.from.includes(b.status)) throw fail(409, "bad_state", `当前状态（${b.status}）不能执行该操作`);
    if (action === "cancel" && !toBookingView(b).canCancel) throw fail(409, "too_late", "距开始不足 2 小时，请致电店家取消");

    const next = await tx.booking.update({
      where: { id: bookingId },
      data: { status: rule.to, rejectReason: action === "reject" ? (opts.reason ?? "该时段无法接待") : undefined },
      include: bookingInclude,
    });
    await tx.bookingEvent.create({ data: { bookingId, fromStatus: b.status, toStatus: rule.to, actor, note: opts.reason } });
    await applyEffects(tx, action, next);
    return next;
  });
  return toBookingView(updated);
}

async function applyEffects(tx: Prisma.TransactionClient, action: BookingAction, b: BookingWithRefs) {
  const when = fmtDateTime(b.startAt);
  const retry = ["换个时间", "看看明天"];
  const notice = (level: "info" | "success" | "warn", text: string, replies?: string[]) =>
    appendEventForUser(b.userId, [{ type: "notice", level, text, bookingId: b.id, replies }], tx);

  switch (action) {
    case "confirm": {
      await enqueue(tx, "notify", { event: "user_confirmed", bookingId: b.id });
      const start = b.startAt.getTime();
      const now = Date.now();
      if (start - now > 24 * 3600000) await enqueue(tx, "remind_user", { bookingId: b.id, kind: "1d" }, new Date(start - 24 * 3600000));
      if (start - now > 2 * 3600000) await enqueue(tx, "remind_user", { bookingId: b.id, kind: "2h" }, new Date(start - 2 * 3600000));
      await enqueue(tx, "auto_complete", { bookingId: b.id }, new Date(b.endAt.getTime() + 2 * 3600000));
      await notice("success", `✅ 店家已确认：${when}，到店前会提醒你`);
      break;
    }
    case "reject":
      await enqueue(tx, "notify", { event: "user_rejected", bookingId: b.id });
      await notice("warn", `店家暂时无法接待 ${when}（${b.rejectReason}），换个时间试试？`, retry);
      break;
    case "expire":
      await enqueue(tx, "notify", { event: "user_expired", bookingId: b.id });
      await notice("warn", `店家暂未确认，${when} 的预约已自动取消，换个时间试试？`, retry);
      break;
    case "cancel":
      await cancelBookingJobs(tx, b.id, ["merchant_reminder", "expire_booking", "remind_user", "auto_complete"]);
      await enqueue(tx, "notify", { event: "merchant_cancelled", bookingId: b.id });
      await notice("info", `已取消 ${when} 的预约`);
      break;
    case "complete":
      await cancelBookingJobs(tx, b.id, ["remind_user", "auto_complete"]);
      await enqueue(tx, "notify", { event: "user_review", bookingId: b.id });
      await appendEventForUser(
        b.userId,
        [
          { type: "notice", level: "success", text: "💈 服务已完成，感谢光临！", bookingId: b.id },
          { type: "review", bookingId: b.id, title: b.style?.title ?? "本次服务" },
        ],
        tx,
      );
      break;
    case "no_show":
      await cancelBookingJobs(tx, b.id, ["remind_user", "auto_complete"]);
      break;
  }
}
