import { signToken, verifyToken } from "@/core/tokens";

// 理发场景的业务令牌载荷与签发/校验。用途字符串保持与已签发令牌兼容（proposal / merchant / bind）。

/** 预约提案：确认接口只信任令牌里的时间、项目与价格 */
export type ProposalPayload = {
  uid: string;
  shopId: string;
  serviceId: string;
  styleId?: string;
  startAt: string;
  people: number;
  priceCents: number;
  remark?: string;
};
export type MerchantPayload = { bid: string };
export type BindPayload = { shopId: string };

export const signProposal = (p: ProposalPayload) => signToken("proposal", p, "10m");
export const verifyProposal = (t: string | null | undefined) => verifyToken<ProposalPayload>(t, "proposal");

export const signMerchantLink = (bookingId: string) => signToken("merchant", { bid: bookingId } satisfies MerchantPayload, "7d");
export const verifyMerchantLink = (t: string | null | undefined) => verifyToken<MerchantPayload>(t, "merchant");

export const signShopBind = (shopId: string, expiresIn = "7d") => signToken("bind", { shopId } satisfies BindPayload, expiresIn);
export const verifyShopBind = (t: string | null | undefined) => verifyToken<BindPayload>(t, "bind");
