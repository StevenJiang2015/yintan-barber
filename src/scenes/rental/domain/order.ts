import type { Prisma, User } from "@/generated/prisma/client";
import { moderateText } from "@/core/adapters/moderation";
import { appendEventForUser } from "@/core/conversation";
import { collectErrorText, db } from "@/core/db";
import { fail } from "@/core/http";
import { enqueue } from "@/core/jobs";
import { formatLocationAddress } from "@/core/map";
import { imagePresetUrl } from "@/core/media";
import { maskPhone, bindVerifiedPhone } from "@/core/phone";
import { fmtDateTime, fmtPrice, shDate, todaySh } from "@/core/time";
import { ToolError, type ToolFacts } from "@/core/agent/tool";
import {
  RENTAL_SCENE_ID,
  type RentalCard,
  type RentalIntent,
  type RentalMessageCard,
  type RentalOrderStatus,
  type RentalOrderView,
  type RentalViewingMode,
} from "../cards";
import { parseOrderAiBriefing } from "./briefing";
import { findAvailableUnit } from "./availability";
import { diffIsoDays, formatIsoDateUtc, parseIsoDateUtc, parseRentConfig } from "./config";
import { calculateStayQuote, factsFromQuote } from "./pricing";
import { signRentalProposal, verifyRentalProposal } from "./tokens";
import { getDefaultViewingStaff, isViewingSlotInGrid, VIEWING_DURATION_MIN } from "./viewing";

export const RENTAL_ORDER_STATUS_TEXT: Record<RentalOrderStatus, string> = {
  PENDING: "待顾问确认",
  CONFIRMED: "已确认",
  CHECKED_IN: "已入住",
  COMPLETED: "已完成",
  REJECTED: "已婉拒",
  EXPIRED: "已超时",
  CANCELLED: "已取消",
};

/**
 * 纯函数：构造「已确认 / 已取消 / 历史」订单的成员可见性过滤条件。
 * - OWNER 查看所属商户全部订单；
 * - STAFF 仅查看自己首次接单/处理的订单（handledByMemberId = member.id）。
 * （待确认 PENDING 订单不经此过滤，全店所有成员均可查看与接单。）
 */
export function buildHandledOrdersWhere(
  memberships: readonly { id: string; providerId: string; role: "OWNER" | "STAFF" }[],
): Prisma.PropertyOrderWhereInput {
  return {
    OR: memberships.map((m) =>
      m.role === "OWNER" ? { providerId: m.providerId } : { providerId: m.providerId, handledByMemberId: m.id },
    ),
  };
}

export const orderFullInclude = {
  user: { select: { phone: true, nickname: true } },
  property: {
    select: {
      id: true,
      title: true,
      coverPosterKey: true,
      city: { select: { name: true } },
      district: { select: { name: true } },
      community: { select: { name: true, address: true, lat: true, lng: true } },
    },
  },
  provider: { select: { id: true, name: true, phone: true } },
  staff: { select: { id: true, name: true } },
  unit: { select: { id: true, unitLabel: true } },
} satisfies Prisma.PropertyOrderInclude;

export type PropertyOrderFull = Prisma.PropertyOrderGetPayload<{ include: typeof orderFullInclude }>;

/** 纯函数：判定电子凭证卡是否应展示「一键导航」（仅限实地看房或短租的进行中订单） */
export function canNavigateOrder(
  kind: "VIEWING" | "STAY",
  viewingMode: RentalViewingMode | null | undefined,
  status: RentalOrderStatus,
): boolean {
  const isOnsite = kind === "STAY" || (kind === "VIEWING" && viewingMode === "IN_PERSON");
  if (!isOnsite) return false;
  return status === "PENDING" || status === "CONFIRMED" || status === "CHECKED_IN";
}

export function toRentalOrderView(o: PropertyOrderFull, opts: { forMerchant?: boolean } = {}): RentalOrderView {
  let scheduleText = "";
  if (o.kind === "VIEWING" && o.startAt) {
    const modeLabel = o.viewingMode === "VIDEO" ? "微信视频带看" : "实地看房";
    scheduleText = `${fmtDateTime(o.startAt)} · ${modeLabel}`;
  } else if (o.kind === "STAY" && o.checkIn && o.checkOut) {
    const ci = formatIsoDateUtc(o.checkIn);
    const co = formatIsoDateUtc(o.checkOut);
    const days = diffIsoDays(ci, co);
    scheduleText = `${ci} 至 ${co}（共 ${days} 晚）`;
  }

  return {
    id: o.id,
    orderNo: o.orderNo,
    kind: o.kind,
    intent: o.intent,
    status: o.status,
    statusText: RENTAL_ORDER_STATUS_TEXT[o.status],
    propertyId: o.property.id,
    propertyTitle: o.property.title,
    communityName: o.property.community.name,
    coverUrl: imagePresetUrl(o.property.coverPosterKey, "thumb", o.property.title),
    providerId: o.provider.id,
    providerName: o.provider.name,
    providerPhone: o.provider.phone ?? undefined,
    viewingMode: o.viewingMode ?? undefined,
    staffName: o.staff?.name,
    scheduleText,
    guests: o.guests,
    estPriceText: o.estPriceCents ? fmtPrice(o.estPriceCents) : undefined,
    remark: o.remark ?? undefined,
    rejectReason: o.rejectReason ?? undefined,
    canCancel: o.status === "PENDING" || o.status === "CONFIRMED",
    communityAddress: formatLocationAddress({
      cityName: o.property.city.name,
      districtName: o.property.district.name,
      communityName: o.property.community.name,
      address: o.property.community.address,
    }),
    communityLat: o.property.community.lat,
    communityLng: o.property.community.lng,
    canNavigate: canNavigateOrder(o.kind, o.viewingMode, o.status),
    ...(opts.forMerchant
      ? {
          customerPhoneMasked: maskPhone(o.user?.phone),
          hasCustomerPhone: Boolean(o.user?.phone),
          unitLabel: o.unit?.unitLabel,
          aiBriefing: parseOrderAiBriefing(o.aiBriefing),
        }
      : {}),
  };
}

function genOrderNo(kind: "VIEWING" | "STAY"): string {
  const prefix = kind === "VIEWING" ? "RV" : "RS";
  const d = todaySh().replace(/-/g, "").slice(2);
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `${prefix}${d}${rand}`;
}

/** 签发看房预约确认卡（15 分钟有效 HMAC 令牌，零写库） */
export async function proposeViewingOrder(params: {
  userId: string;
  scopeKey: string;
  scopeProviderId?: string;
  propertyId: string;
  intent: RentalIntent;
  viewingMode: RentalViewingMode;
  date: string;
  time: string;
  guests?: number;
  remark?: string;
}): Promise<{ card: Extract<RentalCard, { type: "rental_confirm" }>; facts: ToolFacts }> {
  const prop = await db.property.findFirst({
    where: {
      id: params.propertyId,
      active: true,
      ...(params.scopeProviderId ? { providerId: params.scopeProviderId } : {}),
    },
    include: {
      provider: { select: { id: true, name: true } },
      community: { select: { name: true } },
    },
  });
  if (!prop) throw new ToolError("未找到该房源，请重新选择");
  if (params.intent === "SALE" && !prop.saleEnabled) throw new ToolError("该房源暂未开放买卖看房");
  if (params.intent === "RENT" && !prop.rentEnabled) throw new ToolError("该房源暂未开放租房看房");

  const staff = await getDefaultViewingStaff(prop.providerId);
  if (!isViewingSlotInGrid(staff.openHours, params.date, params.time)) {
    throw new ToolError("该时间不在顾问可约时段内，请从时段卡片中选择（开始时间需在营业时间内且整点/半点）");
  }
  const startAt = shDate(params.date, params.time);
  const durationMin = VIEWING_DURATION_MIN[params.viewingMode];
  const endAt = new Date(startAt.getTime() + durationMin * 60_000);
  if (startAt.getTime() < Date.now() + 15 * 60_000) {
    throw new ToolError("看房时间需至少提前 15 分钟预约，请换一个稍后的时段");
  }

  // 预检带看人时段冲突
  const conflict = await db.propertyOrder.findFirst({
    where: {
      kind: "VIEWING",
      staffId: staff.id,
      status: { in: ["PENDING", "CONFIRMED"] },
      startAt: { lt: endAt },
      endAt: { gt: startAt },
    },
    select: { id: true },
  });
  if (conflict) throw new ToolError("该时段顾问已被约满，请换一个可约时段");

  const guests = Math.min(10, Math.max(1, params.guests ?? 1));
  const token = await signRentalProposal({
    uid: params.userId,
    scopeKey: params.scopeKey,
    kind: "VIEWING",
    intent: params.intent,
    providerId: prop.providerId,
    propertyId: prop.id,
    staffId: staff.id,
    viewingMode: params.viewingMode,
    startAt: startAt.toISOString(),
    endAt: endAt.toISOString(),
    guests,
    remark: params.remark,
  });

  const modeText = params.viewingMode === "VIDEO" ? "微信视频带看（约 30 分钟）" : "实地看房（约 45 分钟）";
  return {
    card: {
      type: "rental_confirm",
      token,
      expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
      kind: "VIEWING",
      intent: params.intent,
      summary: {
        propertyTitle: prop.title,
        communityName: prop.community.name,
        providerName: prop.provider.name,
        scheduleText: fmtDateTime(startAt),
        modeText,
        guests,
        remark: params.remark,
      },
    },
    facts: {},
  };
}

/** 签发按天租房意向确认卡（确定性算价 + 预检真实空房 + 15 分钟有效 HMAC 令牌） */
export async function proposeStayOrder(params: {
  userId: string;
  scopeKey: string;
  scopeProviderId?: string;
  propertyId: string;
  checkIn: string;
  checkOut: string;
  guests?: number;
  remark?: string;
}): Promise<{ card: Extract<RentalCard, { type: "rental_confirm" }>; facts: ToolFacts }> {
  const prop = await db.property.findFirst({
    where: {
      id: params.propertyId,
      active: true,
      rentEnabled: true,
      ...(params.scopeProviderId ? { providerId: params.scopeProviderId } : {}),
    },
    include: {
      provider: { select: { id: true, name: true } },
      community: { select: { name: true } },
    },
  });
  if (!prop) throw new ToolError("未找到可租房源，请重新选择");
  const rentCfg = parseRentConfig(prop.rentConfig);
  if (!rentCfg) throw new ToolError("该房源暂未配置租房价格方案");

  if (params.checkIn < todaySh()) throw new ToolError("入住日期不能早于今天");
  const quote = calculateStayQuote(rentCfg, params.checkIn, params.checkOut);

  const freeUnit = await findAvailableUnit(db, prop.id, params.checkIn, params.checkOut, false);
  if (!freeUnit) throw new ToolError("该房源所选日期已无空房，请换个入住日期或查看其他房源");

  const guests = Math.min(prop.maxGuests, Math.max(1, params.guests ?? 2));
  const token = await signRentalProposal({
    uid: params.userId,
    scopeKey: params.scopeKey,
    kind: "STAY",
    intent: "RENT",
    providerId: prop.providerId,
    propertyId: prop.id,
    checkIn: params.checkIn,
    checkOut: params.checkOut,
    estPriceCents: quote.estPriceCents,
    guests,
    remark: params.remark,
  });

  const detailParts = quote.segments.map((s) => `${s.label}${s.days}天×${fmtPrice(s.dailyCents)}`);
  if (quote.discountLabel) detailParts.push(quote.discountLabel);

  return {
    card: {
      type: "rental_confirm",
      token,
      expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
      kind: "STAY",
      intent: "RENT",
      summary: {
        propertyTitle: prop.title,
        communityName: prop.community.name,
        providerName: prop.provider.name,
        scheduleText: `${params.checkIn} 至 ${params.checkOut}（共 ${quote.days} 晚）`,
        guests,
        priceText: `${fmtPrice(quote.estPriceCents)}（折合 ${fmtPrice(quote.avgDailyCents)}/晚，最终以商户确认为准）`,
        priceDetail: detailParts.join(" · "),
        depositText: fmtPrice(quote.depositCents),
        utilityNote: quote.utilityNote,
        remark: params.remark,
      },
    },
    facts: factsFromQuote(quote),
  };
}

/** 确定性下单提交（V6-V7：幂等 + HMAC 验签 + 短信绑手机 + FOR UPDATE 行锁 + 双 GIST 排他约束 409） */
export async function createPropertyOrder(params: {
  user: User;
  token: string;
  idempotencyKey: string;
  phone?: string;
  code?: string;
}) {
  // 1. 幂等快速返回
  const existing = await db.propertyOrder.findUnique({
    where: { idempotencyKey: params.idempotencyKey },
    include: orderFullInclude,
  });
  if (existing) {
    if (existing.userId !== params.user.id) throw fail(403, "forbidden", "无权访问该订单");
    return { order: toRentalOrderView(existing), messages: [] };
  }

  // 2. 验签提案令牌（严禁信任前端传入的价格/时间）
  const p = await verifyRentalProposal(params.token);
  if (!p) throw fail(400, "token_expired", "确认卡已过期，请重新选择时段或日期");
  if (p.uid !== params.user.id) throw fail(403, "forbidden", "该确认卡不属于当前用户");

  // 3. 首次提交需提供手机号与短信验证码（在下方事务内原子校验绑定）
  if (!params.user.phone && (!params.phone || !params.code)) {
    throw fail(400, "phone_required", "首次提交需验证手机号");
  }

  // 4. 校验房源归属与业务配置一致性
  const prop = await db.property.findUnique({
    where: { id: p.propertyId },
    include: { provider: { select: { id: true, status: true } } },
  });
  if (!prop || !prop.active || prop.providerId !== p.providerId || prop.provider.status !== "ACTIVE") {
    throw fail(400, "invalid_proposal", "房源状态已变更，请重新选择");
  }

  const now = new Date();

  // 5. 事务内绑手机 + 行锁 + 写库 + 双 GIST 排他约束兜底 + 事务内事件与 Outbox 任务
  try {
    const { order, eventMsg } = await db.$transaction(async (tx) => {
      if (!params.user.phone) {
        await bindVerifiedPhone(tx, params.user.id, params.phone!, params.code!);
      }

      let unitId: string | null = null;
      let staffId: string | null = null;
      let startAt: Date | null = null;
      let endAt: Date | null = null;
      let checkIn: Date | null = null;
      let checkOut: Date | null = null;
      let estPriceCents: number | null = null;
      let priceBreakdown: Prisma.InputJsonValue | undefined;

      if (p.kind === "VIEWING") {
        if (!p.staffId || !p.startAt || !p.endAt || !p.viewingMode) {
          throw fail(400, "invalid_proposal", "看房提案缺少时段信息");
        }
        staffId = p.staffId;
        startAt = new Date(p.startAt);
        endAt = new Date(p.endAt);
        if (startAt.getTime() < now.getTime()) {
          throw fail(400, "slot_expired", "该看房时段已过，请重新选择");
        }
        // 锁定目标带看人行，串行化同顾问同并发看房下单，杜绝双事务同时插 GIST 索引引发死锁（P2034/40P01）
        const lockedStaff = await tx.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM "ViewingStaff"
          WHERE "id" = ${staffId} AND "active" = true
          FOR UPDATE
        `;
        if (!lockedStaff.length) {
          throw fail(400, "invalid_proposal", "带看顾问状态已变更，请重新选择时段");
        }
        const conflict = await tx.propertyOrder.findFirst({
          where: {
            kind: "VIEWING",
            staffId,
            status: { in: ["PENDING", "CONFIRMED"] },
            startAt: { lt: endAt },
            endAt: { gt: startAt },
          },
          select: { id: true },
        });
        if (conflict) {
          throw fail(409, "slot_taken", "该看房时段刚刚已被预约，请换一个时段");
        }
      } else {
        if (!p.checkIn || !p.checkOut) throw fail(400, "invalid_proposal", "租房提案缺少起止日期");
        const rentCfg = parseRentConfig(prop.rentConfig);
        if (!rentCfg) throw fail(400, "invalid_proposal", "该房源暂未开放租房");
        const quote = calculateStayQuote(rentCfg, p.checkIn, p.checkOut);
        // 锁定目标房源全部活跃 RentalUnit，100% 串行化 STAY 与 RentalBlock
        const freeUnit = await findAvailableUnit(tx, prop.id, p.checkIn, p.checkOut, true);
        if (!freeUnit) throw fail(409, "stay_taken", "该日期刚刚已被订满，请换个日期或房源");

        unitId = freeUnit.id;
        checkIn = parseIsoDateUtc(p.checkIn);
        checkOut = parseIsoDateUtc(p.checkOut);
        estPriceCents = quote.estPriceCents;
        priceBreakdown = quote as unknown as Prisma.InputJsonValue;
      }

      const created = await tx.propertyOrder.create({
        data: {
          orderNo: genOrderNo(p.kind),
          kind: p.kind,
          intent: p.intent,
          status: "PENDING",
          userId: params.user.id,
          providerId: prop.providerId,
          propertyId: prop.id,
          staffId,
          viewingMode: p.viewingMode ?? null,
          startAt,
          endAt,
          unitId,
          checkIn,
          checkOut,
          guests: p.guests,
          estPriceCents,
          priceBreakdown,
          remark: p.remark ?? null,
          idempotencyKey: params.idempotencyKey,
          scopeKey: p.scopeKey,
        },
        include: orderFullInclude,
      });

      await tx.propertyOrderEvent.create({
        data: {
          orderId: created.id,
          fromStatus: null,
          toStatus: "PENDING",
          actor: "user",
          note: p.kind === "VIEWING" ? "用户提交看房预约" : "用户提交按天租房意向",
        },
      });

      const view = toRentalOrderView(created);
      const eventMsg = await appendEventForUser<RentalMessageCard>(
        params.user.id,
        RENTAL_SCENE_ID,
        [{ type: "rental_order_status", order: view }],
        tx,
        p.scopeKey,
      );

      // 异步通知 + 超时自动释放（看房 2h / 租房 12h）
      const timeoutMin = p.kind === "VIEWING" ? 120 : 720;
      await enqueue(
        tx,
        `${RENTAL_SCENE_ID}.notify`,
        { orderId: created.id, event: "order_submitted" },
        now,
      );
      await enqueue(
        tx,
        `${RENTAL_SCENE_ID}.expire_order`,
        { orderId: created.id },
        new Date(now.getTime() + timeoutMin * 60_000),
      );

      return { order: view, eventMsg };
    });

    return { order, messages: [eventMsg] };
  } catch (err) {
    // PostgreSQL GIST 排他约束冲突错误码 23P01 → 明确返回 409（兼容 Prisma 7 @prisma/adapter-pg 嵌套 DriverAdapterError）
    const errText = collectErrorText(err);
    if (errText.includes("property_viewing_no_overlap") || (p.kind === "VIEWING" && errText.includes("23P01"))) {
      throw fail(409, "slot_taken", "该看房时段刚刚已被预约，请换一个时段");
    }
    if (errText.includes("property_stay_no_overlap") || (p.kind === "STAY" && errText.includes("23P01"))) {
      throw fail(409, "stay_taken", "该租房日期刚刚已被预订，请换个日期或房源");
    }
    throw err;
  }
}

const EDITABLE_REMARK_STATUSES = new Set<RentalOrderStatus>(["PENDING", "CONFIRMED"]);

/**
 * 原地更新已提交订单的备注（仅限本人名下 PENDING / CONFIRMED 订单）：
 * 同步写入 PropertyOrder.remark、记录 PropertyOrderEvent，并异步通知商户查看最新备注。
 */
export async function updateMyPropertyOrderRemark(params: {
  userId: string;
  remark: string;
  orderId?: string;
  orderNo?: string;
  providerId?: string;
}): Promise<{ order: RentalOrderView; previousRemark: string | null }> {
  const remark = params.remark.trim();
  if (!remark || remark.length > 120) {
    throw fail(400, "bad_request", "备注内容需在 1–120 字之间");
  }
  const mod = await moderateText(remark);
  if (!mod.ok) {
    throw fail(400, "content_rejected", "这条备注暂时无法处理，换个说法试试");
  }

  return db.$transaction(async (tx) => {
    const whereBase = {
      userId: params.userId,
      ...(params.providerId ? { providerId: params.providerId } : {}),
    };
    const existing = params.orderId
      ? await tx.propertyOrder.findFirst({ where: { ...whereBase, id: params.orderId } })
      : params.orderNo
        ? await tx.propertyOrder.findFirst({ where: { ...whereBase, orderNo: params.orderNo.trim().toUpperCase() } })
        : await tx.propertyOrder.findFirst({
            where: { ...whereBase, status: { in: ["PENDING", "CONFIRMED"] } },
            orderBy: { createdAt: "desc" },
          });

    if (!existing) {
      throw fail(404, "not_found", "未找到可修改备注的待处理订单");
    }
    if (!EDITABLE_REMARK_STATUSES.has(existing.status)) {
      throw fail(409, "order_not_editable", "该订单已结束或已取消，无法再修改备注");
    }

    const updated = await tx.propertyOrder.update({
      where: { id: existing.id },
      data: { remark },
      include: orderFullInclude,
    });

    await tx.propertyOrderEvent.create({
      data: {
        orderId: existing.id,
        fromStatus: existing.status,
        toStatus: existing.status,
        actor: "user",
        note: `用户更新备注：${remark}`,
      },
    });

    if (existing.remark !== remark) {
      await enqueue(tx, `${RENTAL_SCENE_ID}.notify`, { orderId: existing.id, event: "order_remark_updated" }, new Date());
    }

    return { order: toRentalOrderView(updated), previousRemark: existing.remark };
  });
}
