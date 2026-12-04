import { SignJWT, jwtVerify } from "jose";
import { env } from "./env";

// 通用业务令牌（HMAC）：用途（purpose）写入载荷的 p 字段，验签时必须匹配，防止不同用途的令牌被混用。
// 具体载荷结构（如预约提案、商家链接）由各场景定义。

export type TokenPayload = Record<string, unknown>;

const key = () => new TextEncoder().encode(env().TOKEN_SECRET);

export async function signToken<T extends TokenPayload>(purpose: string, payload: T, expiresIn: string): Promise<string> {
  return new SignJWT({ ...payload, p: purpose }).setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime(expiresIn).sign(key());
}

export async function verifyToken<T extends TokenPayload>(token: string | null | undefined, purpose: string): Promise<T | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, key());
    return payload.p === purpose ? (payload as unknown as T) : null;
  } catch {
    return null;
  }
}
