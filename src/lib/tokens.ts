import { SignJWT, jwtVerify } from "jose";
import { env } from "./env";

// 业务令牌：预约提案（10 分钟）、商家操作链接、店主绑定。都用 HMAC 签名，服务端不信任前端传入的业务参数。
export type ProposalPayload = {
  p: "proposal";
  uid: string;
  shopId: string;
  serviceId: string;
  styleId?: string;
  startAt: string;
  people: number;
  priceCents: number;
  remark?: string;
};
export type MerchantPayload = { p: "merchant"; bid: string };
export type BindPayload = { p: "bind"; shopId: string };
type AnyPayload = ProposalPayload | MerchantPayload | BindPayload;

const key = () => new TextEncoder().encode(env().TOKEN_SECRET);

export async function signToken(payload: AnyPayload, expiresIn: string): Promise<string> {
  return new SignJWT(payload).setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime(expiresIn).sign(key());
}

export async function verifyToken<T extends AnyPayload>(token: string | null | undefined, purpose: T["p"]): Promise<T | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, key());
    return payload.p === purpose ? (payload as unknown as T) : null;
  } catch {
    return null;
  }
}
