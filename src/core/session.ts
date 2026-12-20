import { SignJWT, jwtVerify } from "jose";
import { cookies, headers } from "next/headers";
import { db } from "./db";
import { env } from "./env";
import { checkRateLimit } from "./quota";

export const SESSION_COOKIE = "yb_sid";
const MAX_AGE = 60 * 60 * 24 * 30;
const key = () => new TextEncoder().encode(env().SESSION_SECRET);

export async function signSession(uid: string) {
  return new SignJWT({ uid }).setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime(`${MAX_AGE}s`).sign(key());
}

export async function readSessionUid(token: string | undefined): Promise<string | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, key());
    return typeof payload.uid === "string" ? payload.uid : null;
  } catch {
    return null;
  }
}

export const sessionCookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  path: "/",
  maxAge: MAX_AGE,
};

export async function setSession(uid: string) {
  (await cookies()).set(SESSION_COOKIE, await signSession(uid), sessionCookieOptions);
}

export async function getSessionUser() {
  const uid = await readSessionUid((await cookies()).get(SESSION_COOKIE)?.value);
  if (!uid) return null;
  return db.user.findUnique({ where: { id: uid } });
}

/** 每个 IP 每小时最多创建的匿名用户数（防止「换号」绕过单用户 AI 日配额与聊天限流） */
export const ANON_USERS_PER_IP_HOUR = 20;

/** 取当前用户；没有会话时创建匿名用户（非微信环境 / 未开启微信） */
export async function getOrCreateUser() {
  const existing = await getSessionUser();
  if (existing) return existing;
  // 只信任反向代理覆盖写入的 X-Real-IP；本地开发无该头时不限流（避免共享桶误伤）
  const ip = (await headers()).get("x-real-ip")?.trim();
  if (ip) await checkRateLimit(`anon:ip:${ip.slice(0, 64)}`, ANON_USERS_PER_IP_HOUR, 3600_000);
  const user = await db.user.create({ data: {} });
  await setSession(user.id);
  return user;
}
