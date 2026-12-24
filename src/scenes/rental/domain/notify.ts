import { deliver, type Recipient } from "@/core/adapters/notifier";
import type { TemplateMessage } from "@/core/adapters/wechat";
import { db } from "@/core/db";
import { env } from "@/core/env";
import { maskPhone } from "@/core/phone";
import { fmtDateTime, fmtPrice } from "@/core/time";
import { diffIsoDays, formatIsoDateUtc } from "./config";
import { signRentalMerchantLink } from "./tokens";

export type RentalNotifyEvent =
  | "order_submitted"
  | "order_remark_updated"
  | "order_confirm"
  | "order_reject"
  | "order_cancel"
  | "order_expire";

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
  user: { openid: string | null; phone: string | null };
  property: { title: string; community: { name: string } };
  provider: {
    name: string;
    phone: string | null;
    wecomWebhook: string | null;
    members: Array<{ openid: string | null; role: "OWNER" | "STAFF" }>;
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

/** 纯函数：生成房产预约/租房通知对象与多通道投递规格（便于零数据库单测） */
export function buildRentalNotification(
  event: RentalNotifyEvent,
  o: RentalOrderForNotify,
  urls: { baseUrl: string; merchantUrl: string },
  maskedCustomerPhone?: string,
  actor?: string,
): { to: Recipient; message: TemplateMessage; allChannels?: boolean } {
  const schedule = formatScheduleSummary(o);
  const kindLabel =
    o.kind === "STAY" ? "按天租房意向" : o.intent === "RENT" ? "租前看房预约" : "买卖看房预约";
  const pricePart = o.estPriceCents ? `｜预估 ${fmtPrice(o.estPriceCents)}` : "";
  const remarkPart = o.remark ? `｜备注：${o.remark}` : "";

  const userUrl = o.scopeKey.startsWith("provider:")
    ? `${urls.baseUrl}/rental?p=${encodeURIComponent(o.providerId)}`
    : `${urls.baseUrl}/rental`;

  const user: Recipient = { openid: o.user.openid, phone: o.user.phone };
  const ownerOpenid =
    o.provider.members.find((m) => m.role === "OWNER" && m.openid)?.openid ??
    o.provider.members.find((m) => m.openid)?.openid ??
    null;
  const merchant: Recipient = {
    openid: ownerOpenid,
    phone: o.provider.phone,
    wecomWebhook: o.provider.wecomWebhook,
  };

  switch (event) {
    case "order_submitted":
      return {
        to: merchant,
        allChannels: true,
        message: {
          title: `🏠 新${kindLabel}待确认（#${o.orderNo}）`,
          detail: `${o.property.community.name} · ${o.property.title}｜${schedule}｜${o.guests}人${pricePart}｜客户 ${maskedCustomerPhone ?? "未留手机"}${remarkPart}`,
          remark: "点此直达商户工作台一键确认或婉拒",
          url: urls.merchantUrl,
        },
      };

    case "order_remark_updated":
      return {
        to: merchant,
        allChannels: true,
        message: {
          title: `📝 客户补充了${kindLabel}备注（#${o.orderNo}）`,
          detail: `${o.property.community.name} · ${o.property.title}｜${schedule}${remarkPart}`,
          remark: "点此直达商户工作台查看最新备注",
          url: urls.merchantUrl,
        },
      };

    case "order_cancel":
      if (actor === "merchant") {
        return {
          to: user,
          message: {
            title: `⚠️ 商户已取消${kindLabel}（#${o.orderNo}）`,
            detail: `商户「${o.provider.name}」已取消：${o.property.community.name} · ${o.property.title}｜原时段 ${schedule}`,
            remark: o.provider.phone ? `如有疑问请联系顾问 ${o.provider.phone}` : "点击重新选择其他房源或时段",
            url: userUrl,
          },
        };
      }
      return {
        to: merchant,
        allChannels: true,
        message: {
          title: `ℹ️ 客户已取消${kindLabel}（#${o.orderNo}）`,
          detail: `${o.property.community.name} · ${o.property.title}｜原时段 ${schedule} 已释放`,
          remark: "查看详情",
          url: urls.merchantUrl,
        },
      };

    case "order_confirm":
      return {
        to: user,
        message: {
          title: `✅ ${kindLabel}已确认（#${o.orderNo}）`,
          detail: `商户「${o.provider.name}」已确认：${o.property.community.name} · ${o.property.title}｜${schedule}${pricePart}`,
          remark: o.provider.phone ? `顾问电话 ${o.provider.phone}，点击查看详情` : "点击返回对话查看详情",
          url: userUrl,
        },
      };

    case "order_reject":
      return {
        to: user,
        message: {
          title: `⚠️ 商户未能接单（#${o.orderNo}）`,
          detail: `${o.property.community.name} · ${o.property.title}${o.rejectReason ? `｜原因：${o.rejectReason}` : ""}`,
          remark: "点击换个时段或对比其他备选好房",
          url: userUrl,
        },
      };

    case "order_expire":
      return {
        to: user,
        message: {
          title: `⏳ ${kindLabel}超时未确认已释放（#${o.orderNo}）`,
          detail: `${o.property.community.name} · ${o.property.title}｜原时段 ${schedule}`,
          remark: "如需看房/订房可点此重新预约",
          url: userUrl,
        },
      };
  }
}

export async function rentalMerchantOrderLink(orderId: string, providerId: string): Promise<string> {
  const sig = await signRentalMerchantLink(orderId, providerId);
  return `${env().baseUrl}/rental?m=${encodeURIComponent(orderId)}&t=${encodeURIComponent(sig)}`;
}

const VALID_EVENTS: ReadonlySet<string> = new Set<RentalNotifyEvent>([
  "order_submitted",
  "order_confirm",
  "order_reject",
  "order_cancel",
  "order_expire",
]);

/** 读取房产意向单并经由核心多通道适配器投递（支持企微群机器人 Webhook、微信模板消息、阿里云短信） */
export async function notifyRentalOrder(eventRaw: string, orderId: string, actor?: string): Promise<void> {
  if (!orderId || !VALID_EVENTS.has(eventRaw)) return;
  const event = eventRaw as RentalNotifyEvent;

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
      user: { select: { openid: true, phone: true } },
      property: { select: { title: true, community: { select: { name: true } } } },
      provider: {
        select: {
          name: true,
          phone: true,
          wecomWebhook: true,
          members: {
            where: { active: true },
            select: { openid: true, role: true },
            orderBy: { createdAt: "asc" },
          },
        },
      },
    },
  });
  if (!order) return;

  const merchantUrl = await rentalMerchantOrderLink(order.id, order.providerId);
  const spec = buildRentalNotification(
    event,
    order,
    { baseUrl: env().baseUrl, merchantUrl },
    maskPhone(order.user.phone),
    actor,
  );
  await deliver(`rental.${event}`, spec.to, spec.message, { allChannels: spec.allChannels });
}
