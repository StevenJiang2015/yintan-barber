import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/core/db";
import { codeToOpenid } from "@/core/adapters/wechat";
import { SESSION_COOKIE, sessionCookieOptions, signSession } from "@/core/session";

/** 微信网页授权回调：code → openid → 用户 → 会话 Cookie → 回到原页面 */
export async function GET(request: NextRequest) {
  const code = request.nextUrl.searchParams.get("code");
  const state = request.nextUrl.searchParams.get("state");
  const [nonce, nextEnc] = (request.cookies.get("yb_oauth")?.value ?? "").split(".");
  const next = nextEnc ? decodeURIComponent(nextEnc) : "/";
  const safeNext = next.startsWith("/") && !next.startsWith("//") ? next : "/";
  if (!code || !state || state !== nonce) return new NextResponse("授权已失效，请重新打开页面", { status: 400 });

  const openid = await codeToOpenid(code);
  const user = await db.user.upsert({ where: { openid }, create: { openid }, update: {} });
  const res = NextResponse.redirect(new URL(safeNext, request.url));
  res.cookies.set(SESSION_COOKIE, await signSession(user.id), sessionCookieOptions);
  res.cookies.delete("yb_oauth");
  return res;
}
