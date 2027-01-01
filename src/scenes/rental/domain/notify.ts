import { deliver, type NotifyChannel, type Recipient } from "@/core/adapters/notifier";
import type { TemplateMessage } from "@/core/adapters/wechat";
import { appendEventForUser } from "@/core/conversation";
import { db } from "@/core/db";
import { env } from "@/core/env";
import { maskPhone } from "@/core/phone";
import { fmtDateTime, fmtPrice } from "@/core/time";
import { RENTAL_SCENE_ID, type RentalMessageCard } from "../cards";
import { ensureOrderAiBriefing, formatBriefingNotifyLine } from "./briefing";
import { diffIsoDays, formatIsoDateUtc } from "./config";
import { signRentalMerchantLink } from "./tokens";

export type MerchantNotifyTarget = {
  memberId: string;
  role: "OWNER" | "STAFF";
  openid: string;
};

export type RentalNotifyEvent =
  | "order_submitted"
  | "order_remark_updated"
  | "order_confirm"
  | "order_reject"
  | "order_cancel"
  | "order_expire";

export type RentalNotifySpec = {
  target: "user" | "merchant";
  channel: NotifyChannel;
  to: Recipient;
  message: TemplateMessage;
};

export type RentalOrderForNotify = {
  id: string;
  orderNo: string;
  kind: "VIEWING" | "STAY";
  intent: "SALE" | "RENT";
  viewingMode: "IN_PERSON" | "VIDEO" | null;
  startAt: Date | null;
  checkIn: Date | null;
  checkOut: Date | null;
  guests: number;
  estPriceCents: number | null;
  remark: string | null;
  rejectReason: string | null;
  scopeKey: string;
  providerId: string;
  handledByMemberId?: string | null;
  staff?: { name: string } | null;
  user: { openid: string | null; phone: string | null };
  property: { title: string; community: { name: string } };
  provider: {
    name: string;
    phone: string | null;
    wecomWebhook: string | null;
  };
};

function formatScheduleSummary(o: RentalOrderForNotify): string {
  if (o.kind === "VIEWING" && o.startAt) {
    const modeLabel = o.viewingMode === "VIDEO" ? "微信视频带看" : "实地看房";
    return `${fmtDateTime(o.startAt)}（${modeLabel}）`;
  }
  if (o.kind === "STAY" && o.checkIn && o.checkOut) {
    const ci = formatIsoDateUtc(o.checkIn);
    const co = formatIsoDateUtc(o.checkOut);
    const days = diffIsoDays(ci, co);
    return `${ci} 至 ${co}（${days} 晚）`;
  }
  return "待确认时段";
}

function userLink(baseUrl: string, o: RentalOrderForNotify): string {
  return o.scopeKey.startsWith("provider:")
    ? `${baseUrl}/rental?p=${encodeURIComponent(o.providerId)}`
    : `${baseUrl}/rental`;
}

function buildMerchantSpecs(
  event: RentalNotifyEvent,
  o: RentalOrderForNotify,
  message: TemplateMessage,
  merchantTargets?: readonly MerchantNotifyTarget[],
): RentalNotifySpec[] {
  // 企微优先：已配置企业微信群机器人时严格只发企微，避免双通道重复打扰
  if (o.provider.wecomWebhook) {
    return [{ target: "merchant", channel: "wecom", to: { wecomWebhook: o.provider.wecomWebhook }, message }];
  }

  // 无企微时回退个人微信模板消息：待确认单推全店已绑微信的 OWNER+STAFF，其余仅推跟进人或 OWNER
  const candidates = (merchantTargets ?? []).filter((t) => Boolean(t.openid));
  let picked: MerchantNotifyTarget[];
  if (event === "order_submitted") {
    picked = candidates;
  } else {
    const handler = o.handledByMemberId ? candidates.find((t) => t.memberId === o.handledByMemberId) : undefined;
    picked = handler ? [handler] : candidates.filter((t) => t.role === "OWNER");
  }

  const seen = new Set<string>();
  const uniqueTargets: MerchantNotifyTarget[] = [];
  for (const t of picked) {
    if (seen.has(t.openid)) continue;
    seen.add(t.openid);
    uniqueTargets.push(t);
    if (uniqueTargets.length >= 10) break;
  }

  if (uniqueTargets.length > 0) {
    return uniqueTargets.map((t) => ({
      target: "merchant",
      channel: "wechat",
      to: { openid: t.openid },
      message,
    }));
  }

  return [{ target: "merchant", channel: "wecom", to: { wecomWebhook: null }, message }];
}

/**
 * 纯函数：生成买卖看房与短租意向单外部通知投递规格（严格单通道、零兜底）：
 * - C 端用户仅走微信模板消息（channel: "wechat"，仅传 user.openid）；
 * - B 端遵循「企微优先、无企微走个人微信」：有 wecomWebhook 仅发企微群，否则推送已绑 openid 的 OWNER/STAFF。
 */
export function buildRentalNotifications(
  event: RentalNotifyEvent,
  o: RentalOrderForNotify,
  urls: { baseUrl: string; merchantUrl: string },
  maskedCustomerPhone?: string,
  actor?: string,
  opts?: { merchantTargets?: readonly MerchantNotifyTarget[]; briefingLine?: string },
): RentalNotifySpec[] {
  const schedule = formatScheduleSummary(o);
  const kindLabel =
    o.kind === "STAY" ? "短租/旅居意向单" : o.intent === "RENT" ? "租前看房预约" : "买卖看房预约";
  const pricePart = o.estPriceCents ? `｜预估 ${fmtPrice(o.estPriceCents)}` : "";
  const remarkPart = o.remark ? `｜备注：${o.remark}` : "";
  const staffPart = o.kind === "VIEWING" && o.staff?.name ? `｜顾问 ${o.staff.name}` : "";
  const briefingPart = opts?.briefingLine ? `｜简报：${opts.briefingLine}` : "";
  const userUrl = userLink(urls.baseUrl, o);

  const userTo: Recipient = { openid: o.user.openid };

  switch (event) {
    case "order_submitted":
      return buildMerchantSpecs(
        event,
        o,
        {
          title: `🏠 新${kindLabel}待确认（#${o.orderNo}）`,
          detail: `${o.property.community.name} · ${o.property.title}｜${schedule}${staffPart}｜${o.guests}人${pricePart}｜客户 ${maskedCustomerPhone ?? "未留手机"}${remarkPart}${briefingPart}`,
          remark: "点此直达商户工作台一键确认或婉拒",
          url: urls.merchantUrl,
        },
        opts?.merchantTargets,
      );

    case "order_remark_updated":
      return buildMerchantSpecs(
        event,
        o,
        {
          title: `📝 客户补充了${kindLabel}备注（#${o.orderNo}）`,
          detail: `${o.property.community.name} · ${o.property.title}｜${schedule}${staffPart}${remarkPart}`,
          remark: "点此直达商户工作台查看最新备注",
          url: urls.merchantUrl,
        },
        opts?.merchantTargets,
      );

    case "order_cancel":
      if (actor === "merchant") {
        return [
          {
            target: "user",
            channel: "wechat",
            to: userTo,
            message: {
              title: `⚠️ 商户已取消${kindLabel}（#${o.orderNo}）`,
              detail: `商户「${o.provider.name}」已取消：${o.property.community.name} · ${o.property.title}｜原时段 ${schedule}`,
              remark: o.provider.phone ? `如有疑问请联系顾问 ${o.provider.phone}` : "点击重新选择其他房源或时段",
              url: userUrl,
            },
          },
        ];
      }
      return buildMerchantSpecs(
        event,
        o,
        {
          title: `ℹ️ 客户已取消${kindLabel}（#${o.orderNo}）`,
          detail: `${o.property.community.name} · ${o.property.title}｜原时段 ${schedule}${staffPart} 已释放`,
          remark: "查看详情",
          url: urls.merchantUrl,
        },
        opts?.merchantTargets,
      );

    case "order_confirm":
      return [
        {
          target: "user",
          channel: "wechat",
          to: userTo,
          message: {
            title: `✅ ${kindLabel}已确认（#${o.orderNo}）`,
            detail: `商户「${o.provider.name}」已确认：${o.property.community.name} · ${o.property.title}｜${schedule}${pricePart}`,
            remark: o.provider.phone ? `顾问电话 ${o.provider.phone}，点击查看详情` : "点击返回对话查看详情",
            url: userUrl,
          },
        },
      ];

    case "order_reject":
      return [
        {
          target: "user",
          channel: "wechat",
          to: userTo,
          message: {
            title: `⚠️ 商户未能接单（#${o.orderNo}）`,
            detail: `${o.property.community.name} · ${o.property.title}${o.rejectReason ? `｜原因：${o.rejectReason}` : ""}`,
            remark: "点击换个时段或对比其他备选好房",
            url: userUrl,
          },
        },
      ];

    case "order_expire":
      return [
        {
          target: "user",
          channel: "wechat",
          to: userTo,
          message: {
            title: `⏳ ${kindLabel}超时未确认已释放（#${o.orderNo}）`,
            detail: `${o.property.community.name} · ${o.property.title}｜原时段 ${schedule}`,
            remark: "如需可点此重新提交",
            url: userUrl,
          },
        },
        ...buildMerchantSpecs(
          event,
          o,
          {
            title: `⏳ ${kindLabel}超时未确认已释放（#${o.orderNo}）`,
            detail: `${o.property.community.name} · ${o.property.title}｜原时段 ${schedule}${staffPart}｜客户 ${maskedCustomerPhone ?? "未留手机"}`,
            remark: "该意向单已自动释放，点此打开工作台查看",
            url: urls.merchantUrl,
          },
          opts?.merchantTargets,
        ),
      ];
  }
}

export async function rentalMerchantOrderLink(orderId: string, providerId: string): Promise<string> {
  const sig = await signRentalMerchantLink(orderId, providerId);
  return `${env().baseUrl}/rental?m=${encodeURIComponent(orderId)}&t=${encodeURIComponent(sig)}`;
}

const VALID_EVENTS: ReadonlySet<string> = new Set<RentalNotifyEvent>([
  "order_submitted",
  "order_remark_updated",
  "order_confirm",
  "order_reject",
  "order_cancel",
  "order_expire",
]);

export function isValidRentalNotifyEvent(eventRaw: string): eventRaw is RentalNotifyEvent {
  return VALID_EVENTS.has(eventRaw);
}

/** 纯函数：生成看房前 2 小时双向提醒（C 端站内+微信模板 / B 端企微群，严格单通道零兜底） */
export function buildViewingRemindNotifications(
  o: RentalOrderForNotify,
  urls: { baseUrl: string; merchantUrl: string },
  maskedCustomerPhone?: string,
): {
  user: RentalNotifySpec & { noticeText: string };
  merchant: RentalNotifySpec;
} {
  const schedule = formatScheduleSummary(o);
  const userUrl = userLink(urls.baseUrl, o);
  const contactNote = o.provider.phone ? `，顾问电话 ${o.provider.phone}` : "";
  const staffPart = o.staff?.name ? `｜顾问 ${o.staff.name}` : "";
  const noticeText = `⏰ 提醒：您预约的看房（${o.property.community.name} · ${o.property.title}）将于 ${schedule} 开始${contactNote}。`;

  return {
    user: {
      target: "user",
      channel: "wechat",
      to: { openid: o.user.openid },
      noticeText,
      message: {
        title: `⏰ 看房前 2 小时提醒（#${o.orderNo}）`,
        detail: `${o.property.community.name} · ${o.property.title}｜${schedule}`,
        remark: o.provider.phone ? `顾问电话 ${o.provider.phone}，点击查看详情或导航` : "点击返回对话查看详情或导航",
        url: userUrl,
      },
    },
    merchant: {
      target: "merchant",
      channel: "wecom",
      to: { wecomWebhook: o.provider.wecomWebhook },
      message: {
        title: `⏰ 带看前 2 小时提醒（#${o.orderNo}）`,
        detail: `${o.property.community.name} · ${o.property.title}｜${schedule}${staffPart}｜客户 ${maskedCustomerPhone ?? "未留手机"}${o.remark ? `｜备注：${o.remark}` : ""}`,
        remark: "请提前联系客户确认，点此打开工作台",
        url: urls.merchantUrl,
      },
    },
  };
}

/** 执行看房前 2 小时双向提醒（仅当订单仍为 VIEWING + CONFIRMED 时发送） */
export async function notifyViewingReminder(orderId: string): Promise<{ sent: boolean; reason?: string }> {
  if (!orderId) return { sent: false, reason: "missing_order_id" };

  const order = await db.propertyOrder.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      orderNo: true,
      userId: true,
      kind: true,
      status: true,
      intent: true,
      viewingMode: true,
      startAt: true,
      checkIn: true,
      checkOut: true,
      guests: true,
      estPriceCents: true,
      remark: true,
      rejectReason: true,
      scopeKey: true,
      providerId: true,
      staff: { select: { name: true } },
      user: { select: { openid: true, phone: true } },
      property: { select: { title: true, community: { select: { name: true } } } },
      provider: {
        select: {
          name: true,
          phone: true,
          wecomWebhook: true,
        },
      },
    },
  });
  if (!order || order.kind !== "VIEWING" || order.status !== "CONFIRMED") {
    return { sent: false, reason: "not_eligible" };
  }

  const merchantUrl = await rentalMerchantOrderLink(order.id, order.providerId);
  const spec = buildViewingRemindNotifications(
    order,
    { baseUrl: env().baseUrl, merchantUrl },
    maskPhone(order.user.phone),
  );

  await appendEventForUser<RentalMessageCard>(
    order.userId,
    RENTAL_SCENE_ID,
    [{ type: "notice", level: "info", text: spec.user.noticeText, refId: order.id, replies: ["我的看房/租房单"] }],
    undefined,
    order.scopeKey,
  );
  await Promise.all([
    deliver("rental.viewing_remind.user", spec.user.to, spec.user.message, { channel: spec.user.channel }),
    deliver("rental.viewing_remind.merchant", spec.merchant.to, spec.merchant.message, {
      channel: spec.merchant.channel,
    }),
  ]);
  return { sent: true };
}

/** 读取意向单（VIEWING / STAY）并生成 AI 简报，经由单通道适配器投递 */
export async function notifyRentalOrder(eventRaw: string, orderId: string, actor?: string): Promise<void> {
  if (!orderId || !isValidRentalNotifyEvent(eventRaw)) return;
  const event = eventRaw;

  const order = await db.propertyOrder.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      orderNo: true,
      kind: true,
      intent: true,
      viewingMode: true,
      startAt: true,
      checkIn: true,
      checkOut: true,
      guests: true,
      estPriceCents: true,
      remark: true,
      rejectReason: true,
      scopeKey: true,
      providerId: true,
      handledByMemberId: true,
      staff: { select: { name: true } },
      user: { select: { openid: true, phone: true } },
      property: { select: { title: true, community: { select: { name: true } } } },
      provider: {
        select: {
          name: true,
          phone: true,
          wecomWebhook: true,
        },
      },
    },
  });
  if (!order) return;

  // P0-1: 首次提交时生成并缓存客户 AI 跟进简报，同时提取 1 行摘要随通知投递
  let briefingLine = "";
  if (event === "order_submitted") {
    try {
      const briefing = await ensureOrderAiBriefing(order.id);
      briefingLine = formatBriefingNotifyLine(briefing);
    } catch (err) {
      console.warn("[notify] AI briefing generation skipped", err);
    }
  }

  // P0-2: 仅当未配置企微群机器人时，查询已绑定个人微信 openid 的活跃商户成员
  let merchantTargets: MerchantNotifyTarget[] = [];
  if (!order.provider.wecomWebhook) {
    const members = await db.providerMember.findMany({
      where: { providerId: order.providerId, active: true, user: { openid: { not: null } } },
      select: { id: true, role: true, user: { select: { openid: true } } },
      orderBy: { createdAt: "asc" },
      take: 20,
    });
    merchantTargets = members
      .filter((m): m is typeof m & { user: { openid: string } } => Boolean(m.user.openid))
      .map((m) => ({ memberId: m.id, role: m.role, openid: m.user.openid }));
  }

  const merchantUrl = await rentalMerchantOrderLink(order.id, order.providerId);
  const specs = buildRentalNotifications(
    event,
    order,
    { baseUrl: env().baseUrl, merchantUrl },
    maskPhone(order.user.phone),
    actor,
    { merchantTargets, briefingLine },
  );
  await Promise.all(
    specs.map((spec) =>
      deliver(
        specs.length > 1 ? `rental.${event}.${spec.target}` : `rental.${event}`,
        spec.to,
        spec.message,
        { channel: spec.channel },
      ),
    ),
  );
}
