import { NextResponse, type NextRequest } from "next/server";

// 微信内打开且没有会话时，先走网页授权（snsapi_base 静默）拿 openid；非微信环境放行，由前端创建匿名会话。
export function proxy(request: NextRequest) {
  const wechatOn = process.env.WECHAT_MODE && process.env.WECHAT_MODE !== "off" && process.env.WECHAT_APPID;
  if (!wechatOn || request.cookies.has("yb_sid")) return NextResponse.next();
  if (!/MicroMessenger/i.test(request.headers.get("user-agent") ?? "")) return NextResponse.next();
  const next = request.nextUrl.pathname + request.nextUrl.search;
  const url = new URL("/api/auth/wx/login", request.url);
  url.searchParams.set("next", next);
  return NextResponse.redirect(url);
}

export const config = { matcher: ["/", "/gallery", "/rental", "/rental/:path*"] };
