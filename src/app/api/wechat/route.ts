import { type NextRequest } from "next/server";
import { env } from "@/core/env";
import { checkSignature } from "@/core/adapters/wechat";
import { buildWechatAutoReply } from "@/scenes/wechat";

// 统一服务号/测试号“服务器配置”回调：支持带参关注（subscribe qrscene_*）与已关注扫码（SCAN）直达对应商家私域 H5。
// 测试号为明文模式；正式服务号建议“安全模式”（AES 加密），上线前在此补充解密。必须 5 秒内返回。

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

function textReply(to: string, from: string, content: string) {
  const xml = `<xml><ToUserName><![CDATA[${to}]]></ToUserName><FromUserName><![CDATA[${from}]]></FromUserName><CreateTime>${Math.floor(Date.now() / 1000)}</CreateTime><MsgType><![CDATA[text]]></MsgType><Content><![CDATA[${content}]]></Content></xml>`;
  return new Response(xml, { headers: { "content-type": "application/xml" } });
}

export async function POST(req: NextRequest) {
  if (!verified(req)) return new Response("invalid signature", { status: 401 });
  const xml = await req.text();
  const user = field(xml, "FromUserName");
  const me = field(xml, "ToUserName");
  if (!user || !me) return new Response("success");

  const reply = await buildWechatAutoReply({
    msgType: field(xml, "MsgType"),
    event: field(xml, "Event"),
    eventKey: field(xml, "EventKey"),
    baseUrl: env().baseUrl,
  });

  if (reply) return textReply(user, me, reply);
  return new Response("success");
}
