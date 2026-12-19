import { db } from "../db";
import { env } from "../env";
import { sendNotifySms } from "./sms";
import { sendTemplate, wechatEnabled, type TemplateMessage } from "./wechat";

// 通知内容抽象为 {event, message}，由各通道适配器映射。用户：模板消息优先，失败或无 openid 时短信兜底；
// 店主：模板消息 + 短信 + 企业微信群机器人（如配置）同时发送。
export type Recipient = { openid?: string | null; phone?: string | null; wecomWebhook?: string | null };

export async function deliver(event: string, to: Recipient, msg: TemplateMessage, opts: { allChannels?: boolean } = {}) {
  const text = `${msg.title}｜${msg.detail}${msg.remark ? `｜${msg.remark}` : ""} ${msg.url}`;
  let delivered = false;
  const errors: string[] = [];

  if (wechatEnabled() && to.openid) {
    delivered = await attempt("wechat", to.openid, event, text, () => sendTemplate(to.openid!, msg), errors);
  }
  if ((!delivered || opts.allChannels) && to.phone) {
    delivered = (await attempt("sms", to.phone, event, text, () => sendNotifySms(to.phone!, text), errors)) || delivered;
  }
  if (opts.allChannels && to.wecomWebhook) {
    const hook = to.wecomWebhook;
    delivered = (await attempt("wecom", "webhook", event, text, () => postWecom(hook, text), errors)) || delivered;
  }
  if (!delivered) {
    // 没有任何可用通道（例如匿名用户未绑定手机）：记录日志，用户仍可在对话页看到状态通知
    await log("log", to.openid ?? to.phone ?? "unknown", event, text, env().demo, errors.join("; ") || "no channel");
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
