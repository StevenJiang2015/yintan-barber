import { createHash } from "node:crypto";
import { db } from "../db";
import { env } from "../env";

// 微信适配器：测试号（test）与正式服务号（prod）接口相同，差别只在 AppID/Secret 与模板。
const API = "https://api.weixin.qq.com";

export function wechatEnabled() {
  const e = env();
  return e.WECHAT_MODE !== "off" && !!e.WECHAT_APPID && !!e.WECHAT_SECRET;
}

/** 网页授权（snsapi_base 静默授权，只拿 openid） */
export function oauthUrl(redirectUri: string, state: string) {
  const q = new URLSearchParams({
    appid: env().WECHAT_APPID,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "snsapi_base",
    state,
  });
  return `https://open.weixin.qq.com/connect/oauth2/authorize?${q.toString()}#wechat_redirect`;
}

export async function codeToOpenid(code: string): Promise<string> {
  const e = env();
  const q = new URLSearchParams({ appid: e.WECHAT_APPID, secret: e.WECHAT_SECRET, code, grant_type: "authorization_code" });
  const res = await fetch(`${API}/sns/oauth2/access_token?${q}`);
  const json = (await res.json()) as { openid?: string; errcode?: number; errmsg?: string };
  if (!json.openid) throw new Error(`微信网页授权失败: ${json.errcode} ${json.errmsg}`);
  return json.openid;
}

/** 稳定版 access_token，缓存到数据库，多实例共享 */
export async function getAccessToken(): Promise<string> {
  const cached = await db.wxToken.findUnique({ where: { key: "access_token" } });
  if (cached && cached.expiresAt.getTime() - Date.now() > 5 * 60 * 1000) return cached.value;
  const e = env();
  const res = await fetch(`${API}/cgi-bin/stable_token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ grant_type: "client_credential", appid: e.WECHAT_APPID, secret: e.WECHAT_SECRET, force_refresh: false }),
  });
  const json = (await res.json()) as { access_token?: string; expires_in?: number; errcode?: number; errmsg?: string };
  if (!json.access_token) throw new Error(`获取 access_token 失败: ${json.errcode} ${json.errmsg}`);
  const expiresAt = new Date(Date.now() + (json.expires_in ?? 7200) * 1000);
  await db.wxToken.upsert({
    where: { key: "access_token" },
    create: { key: "access_token", value: json.access_token, expiresAt },
    update: { value: json.access_token, expiresAt },
  });
  return json.access_token;
}

export type TemplateMessage = { title: string; detail: string; remark?: string; url: string };

/**
 * 发送模板消息。测试号使用一个通用自定义模板（title/detail/remark 三个字段）；
 * 正式服务号只能从类目模板库选用，上线时在 toTemplateData 中按事件映射到具体模板与字段。
 */
export async function sendTemplate(openid: string, msg: TemplateMessage): Promise<void> {
  const e = env();
  const templateId = e.WECHAT_TPL_GENERIC;
  if (!templateId) throw new Error("未配置 WECHAT_TPL_GENERIC");
  const token = await getAccessToken();
  const res = await fetch(`${API}/cgi-bin/message/template/send?access_token=${token}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ touser: openid, template_id: templateId, url: msg.url, data: toTemplateData(msg) }),
  });
  const json = (await res.json()) as { errcode?: number; errmsg?: string };
  if (json.errcode) throw new Error(`模板消息发送失败: ${json.errcode} ${json.errmsg}`);
}

function toTemplateData(msg: TemplateMessage) {
  return {
    title: { value: msg.title },
    detail: { value: msg.detail },
    remark: { value: msg.remark ?? "" },
  };
}

/** 服务器配置校验：sha1(sort(token, timestamp, nonce)) === signature */
export function checkSignature(signature: string, timestamp: string, nonce: string): boolean {
  const token = env().WECHAT_TOKEN;
  if (!token) return false;
  const digest = createHash("sha1").update([token, timestamp, nonce].sort().join("")).digest("hex");
  return digest === signature;
}
