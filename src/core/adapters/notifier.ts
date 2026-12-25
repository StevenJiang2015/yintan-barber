import { db } from "../db";
import { env } from "../env";
import { sendNotifySms } from "./sms";
import { sendTemplate, wechatEnabled, type TemplateMessage } from "./wechat";

// 通知投递适配器：
// - 支持显式指定单通道（opts.channel = "wechat" | "wecom"），严格单通道、不做兜底；
// - 默认禁用通知短信（SMS 仅用于 C 端验证码，防止误扣费），仅当显式传入 opts.allowSms: true 才允许发送通知短信。
export type Recipient = { openid?: string | null; phone?: string | null; wecomWebhook?: string | null };
export type NotifyChannel = "wechat" | "wecom";
export type DeliverOptions = {
  /** 显式单通道：仅投递指定通道，不做跨通道兜底 */
  channel?: NotifyChannel;
  /** 兼容历史调用：同时投递所有可用通道（受 allowSms 控制） */
  allChannels?: boolean;
  /** 默认 false：通知场景禁止误发短信产生费用 */
  allowSms?: boolean;
};

export async function deliver(event: string, to: Recipient, msg: TemplateMessage, opts: DeliverOptions = {}) {
  const text = `${msg.title}｜${msg.detail}${msg.remark ? `｜${msg.remark}` : ""} ${msg.url}`;
  let delivered = false;
  const errors: string[] = [];

  if (opts.channel === "wechat") {
    if (wechatEnabled() && to.openid) {
      delivered = await attempt("wechat", to.openid, event, text, () => sendTemplate(to.openid!, msg, event), errors);
    }
    if (!delivered) {
      await log("log", to.openid ?? "unknown", event, text, env().demo, errors.join("; ") || "no wechat channel");
    }
    return;
  }

  if (opts.channel === "wecom") {
    if (to.wecomWebhook) {
      const hook = to.wecomWebhook;
      delivered = await attempt("wecom", "webhook", event, text, () => postWecom(hook, text), errors);
    }
    if (!delivered) {
      await log("log", "webhook", event, text, env().demo, errors.join("; ") || "no wecom channel");
    }
    return;
  }

  if (wechatEnabled() && to.openid) {
    delivered = await attempt("wechat", to.openid, event, text, () => sendTemplate(to.openid!, msg, event), errors);
  }
  if (opts.allowSms && (!delivered || opts.allChannels) && to.phone) {
    delivered = (await attempt("sms", to.phone, event, text, () => sendNotifySms(to.phone!, text), errors)) || delivered;
  }
  if (opts.allChannels && to.wecomWebhook) {
    const hook = to.wecomWebhook;
    delivered = (await attempt("wecom", "webhook", event, text, () => postWecom(hook, text), errors)) || delivered;
  }
  if (!delivered) {
    // 没有任何可用通道：仅记录日志（不回退短信）
    await log("log", to.openid ?? to.wecomWebhook ?? "unknown", event, text, env().demo, errors.join("; ") || "no channel");
  }
}

async function attempt(channel: string, target: string, event: string, content: string, fn: () => Promise<void>, errors: string[]) {
  try {
    await fn();
    await log(channel, target, event, content, true);
    return true;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    errors.push(`${channel}: ${msg}`);
    await log(channel, target, event, content, false, msg);
    return false;
  }
}

async function log(channel: string, target: string, event: string, content: string, ok: boolean, error?: string) {
  console.info(`[notify:${channel}] ${event} -> ${target} ok=${ok}${error ? ` err=${error}` : ""}\n  ${content}`);
  await db.notifyLog.create({ data: { channel, target, event, content, ok, error } });
}

export async function postWecom(webhook: string, text: string) {
  const res = await fetch(webhook, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ msgtype: "text", text: { content: text } }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`企业微信机器人 HTTP ${res.status}`);
  const json = (await res.json()) as { errcode?: number; errmsg?: string };
  if (json.errcode) throw new Error(`企业微信机器人发送失败: ${json.errmsg}`);
}
