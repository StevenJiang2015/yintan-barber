import { deliver, type NotifyChannel, type Recipient } from "@/core/adapters/notifier";
import type { TemplateMessage } from "@/core/adapters/wechat";
import { appendEventForUser } from "@/core/conversation";
import { db } from "@/core/db";
import { env } from "@/core/env";
import { maskPhone } from "@/core/phone";
import { fmtDateTime, fmtPrice } from "@/core/time";
import { RENTAL_SCENE_ID, type RentalMessageCard } from "../cards";
import { diffIsoDays, formatIsoDateUtc } from "./config";
import { signRentalMerchantLink } from "./tokens";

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

/**
 * 纯函数：生成买卖看房外部通知投递规格（严格单通道、零兜底）：
 * - 租房单（STAY）暂不发外部通知，直接返回 []；
 * - C 端用户仅走微信模板消息（channel: "wechat"，仅传 user.openid）；
 * - B 端顾问仅走企业微信群机器人（channel: "wecom"，仅传 provider.wecomWebhook）。
 */
export function buildRentalNotifications(
  event: RentalNotifyEvent,
  o: RentalOrderForNotify,
  urls: { baseUrl: string; merchantUrl: string },
  maskedCustomerPhone?: string,
  actor?: string,
): RentalNotifySpec[] {
  if (o.kind !== "VIEWING") return [];

  const schedule = formatScheduleSummary(o);
  const kindLabel = o.intent === "RENT" ? "租前看房预约" : "买卖看房预约";
  const pricePart = o.estPriceCents ? `｜预估 ${fmtPrice(o.estPriceCents)}` : "";
  const remarkPart = o.remark ? `｜备注：${o.remark}` : "";
  const staffPart = o.staff?.name ? `｜顾问 ${o.staff.name}` : "";
  const userUrl = userLink(urls.baseUrl, o);

  const userTo: Recipient = { openid: o.user.openid };
  const merchantTo: Recipient = { wecomWebhook: o.provider.wecomWebhook };

  switch (event) {
    case "order_submitted":
      return [
        {
          target: "merchant",
          channel: "wecom",
          to: merchantTo,
          message: {
            title: `🏠 新${kindLabel}待确认（#${o.orderNo}）`,
            detail: `${o.property.community.name} · ${o.property.title}｜${schedule}${staffPart}｜${o.guests}人${pricePart}｜客户 ${maskedCustomerPhone ?? "未留手机"}${remarkPart}`,
            remark: "点此直达商户工作台一键确认或婉拒",
            url: urls.merchantUrl,
          },
        },
      ];

    case "order_remark_updated":
      return [
        {
          target: "merchant",
          channel: "wecom",
          to: merchantTo,
          message: {
            title: `📝 客户补充了${kindLabel}备注（#${o.orderNo}）`,
            detail: `${o.property.community.name} · ${o.property.title}｜${schedule}${staffPart}${remarkPart}`,
            remark: "点此直达商户工作台查看最新备注",
            url: urls.merchantUrl,
          },
        },
      ];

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
      return [
        {
          target: "merchant",
          channel: "wecom",
          to: merchantTo,
          message: {
            title: `ℹ️ 客户已取消${kindLabel}（#${o.orderNo}）`,
            detail: `${o.property.community.name} · ${o.property.title}｜原时段 ${schedule}${staffPart} 已释放`,
            remark: "查看详情",
            url: urls.merchantUrl,
          },
        },
      ];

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
            remark: "如需看房可点此重新预约",
            url: userUrl,
          },
        },
        {
          target: "merchant",
          channel: "wecom",
          to: merchantTo,
          message: {
            title: `⏳ ${kindLabel}超时未确认已释放（#${o.orderNo}）`,
            detail: `${o.property.community.name} · ${o.property.title}｜原时段 ${schedule}${staffPart}｜客户 ${maskedCustomerPhone ?? "未留手机"}`,
            remark: "该预约已自动释放，点此打开工作台查看",
            url: urls.merchantUrl,
          },
        },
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

/** 读取看房预约并经由单通道适配器投递（C 端微信模板消息 / B 端企业微信群机器人） */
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
  if (!order || order.kind !== "VIEWING") return;

  const merchantUrl = await rentalMerchantOrderLink(order.id, order.providerId);
  const specs = buildRentalNotifications(
    event,
    order,
    { baseUrl: env().baseUrl, merchantUrl },
    maskPhone(order.user.phone),
    actor,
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
