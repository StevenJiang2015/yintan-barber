import { type NextRequest } from "next/server";
import { env } from "@/core/env";
import { checkSignature } from "@/core/adapters/wechat";
import { buildEncryptedReply, decryptWechatMessage, verifyMsgSignature } from "@/core/adapters/wechat-crypto";
import { buildWechatAutoReply } from "@/scenes/wechat";

// 统一服务号/测试号“服务器配置”回调：支持带参关注（subscribe qrscene_*）与已关注扫码（SCAN）直达对应商家私域 H5。
// 测试号为明文模式；正式服务号配置 WECHAT_AES_KEY 后走「安全模式」（AES 加解密 + msg_signature 校验），并拒绝明文包。必须 5 秒内返回。

function verified(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  return checkSignature(q.get("signature") ?? "", q.get("timestamp") ?? "", q.get("nonce") ?? "");
}

export async function GET(req: NextRequest) {
  if (!verified(req)) return new Response("invalid signature", { status: 401 });
  return new Response(req.nextUrl.searchParams.get("echostr") ?? "");
}

const field = (xml: string, name: string) =>
  xml.match(new RegExp(`<${name}><!\\[CDATA\\[(.*?)\\]\\]></${name}>`, "s"))?.[1] ??
  xml.match(new RegExp(`<${name}>(.*?)</${name}>`, "s"))?.[1];

function textReplyXml(to: string, from: string, content: string) {
  return `<xml><ToUserName><![CDATA[${to}]]></ToUserName><FromUserName><![CDATA[${from}]]></FromUserName><CreateTime>${Math.floor(Date.now() / 1000)}</CreateTime><MsgType><![CDATA[text]]></MsgType><Content><![CDATA[${content}]]></Content></xml>`;
}

const xmlResponse = (xml: string) => new Response(xml, { headers: { "content-type": "application/xml" } });

export async function POST(req: NextRequest) {
  if (!verified(req)) return new Response("invalid signature", { status: 401 });
  const e = env();
  const q = req.nextUrl.searchParams;
  const body = await req.text();
  const aes = Boolean(e.WECHAT_AES_KEY);

  let xml = body;
  if (aes) {
    // 安全模式：明文包一律拒收，防止伪造明文事件绕过加密
    if (q.get("encrypt_type") !== "aes") return new Response("encrypted message required", { status: 400 });
    const encrypt = field(body, "Encrypt") ?? "";
    const ts = q.get("timestamp") ?? "";
    const nonce = q.get("nonce") ?? "";
    if (!encrypt || !verifyMsgSignature(e.WECHAT_TOKEN, ts, nonce, encrypt, q.get("msg_signature") ?? "")) {
      return new Response("invalid msg_signature", { status: 401 });
    }
    try {
      xml = decryptWechatMessage(encrypt, e.WECHAT_AES_KEY, e.WECHAT_APPID);
    } catch {
      return new Response("decrypt failed", { status: 400 });
    }
  }

  const user = field(xml, "FromUserName");
  const me = field(xml, "ToUserName");
  if (!user || !me) return new Response("success");

  const reply = await buildWechatAutoReply({
    msgType: field(xml, "MsgType"),
    event: field(xml, "Event"),
    eventKey: field(xml, "EventKey"),
    baseUrl: e.baseUrl,
  });

  if (!reply) return new Response("success");
  const replyXml = textReplyXml(user, me, reply);
  if (!aes) return xmlResponse(replyXml);
  return xmlResponse(buildEncryptedReply(replyXml, { token: e.WECHAT_TOKEN, encodingAesKey: e.WECHAT_AES_KEY, appId: e.WECHAT_APPID }));
}
