import { type NextRequest } from "next/server";
import { env } from "@/core/env";
import { checkSignature } from "@/core/adapters/wechat";

// 服务号/测试号“服务器配置”回调。主流程在 H5 中完成，这里只做引导：关注 → 欢迎语 + 对话链接；发消息 → 引导链接。
// 测试号为明文模式；正式服务号建议“安全模式”（AES 加密），上线前在此补充解密。必须 5 秒内返回。

function verified(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  return checkSignature(q.get("signature") ?? "", q.get("timestamp") ?? "", q.get("nonce") ?? "");
}

export async function GET(req: NextRequest) {
  if (!verified(req)) return new Response("invalid signature", { status: 401 });
  return new Response(req.nextUrl.searchParams.get("echostr") ?? "");
}

const field = (xml: string, name: string) => xml.match(new RegExp(`<${name}><!\\[CDATA\\[(.*?)\\]\\]></${name}>`, "s"))?.[1] ?? xml.match(new RegExp(`<${name}>(.*?)</${name}>`, "s"))?.[1];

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
  const link = `<a href="${env().baseUrl}/">👉 点这里和 AI 预约助手聊聊</a>`;
  const type = field(xml, "MsgType");
  if (type === "event" && field(xml, "Event") === "subscribe") {
    return textReply(user, me, `欢迎关注！看发型、约时间、问地址，一句话搞定～\n${link}`);
  }
  if (type === "text") return textReply(user, me, `我是 AI 预约助手，在这里可以看发型、直接预约：\n${link}`);
  return new Response("success");
}
