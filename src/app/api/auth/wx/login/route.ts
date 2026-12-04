import { randomBytes } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { env } from "@/core/env";
import { oauthUrl, wechatEnabled } from "@/core/adapters/wechat";

/** 跳转微信网页授权。state 只放随机串（微信限制 128 字节），回跳地址存在短期 Cookie 中 */
export async function GET(request: NextRequest) {
  const raw = request.nextUrl.searchParams.get("next") ?? "/";
  const next = raw.startsWith("/") && !raw.startsWith("//") ? raw : "/";
  if (!wechatEnabled()) return NextResponse.redirect(new URL(next, request.url));
  const state = randomBytes(8).toString("hex");
  const res = NextResponse.redirect(oauthUrl(`${env().baseUrl}/api/auth/wx/callback`, state));
  res.cookies.set("yb_oauth", `${state}.${encodeURIComponent(next)}`, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 600 });
  return res;
}
