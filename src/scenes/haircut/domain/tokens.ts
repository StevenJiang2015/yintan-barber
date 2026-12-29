import { signToken, verifyToken } from "@/core/tokens";
import { HAIRCUT_SCENE_ID } from "../cards";

// 理发场景的业务令牌载荷与签发/校验。用途统一带场景前缀（haircut:*），避免跨场景混用。
const PURPOSE = {
  proposal: `${HAIRCUT_SCENE_ID}:proposal`,
  merchant: `${HAIRCUT_SCENE_ID}:merchant`,
  bind: `${HAIRCUT_SCENE_ID}:bind`,
} as const;

/** 预约提案：确认接口只信任令牌里的店铺、时间、项目与价格 */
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
export type MerchantPayload = { bid: string; shopId: string };
export type BindPayload = { shopId: string };

export const signProposal = (p: ProposalPayload) => signToken(PURPOSE.proposal, p, "10m");
export const verifyProposal = (t: string | null | undefined) => verifyToken<ProposalPayload>(t, PURPOSE.proposal);

export const signMerchantLink = (bookingId: string, shopId: string) =>
  signToken(PURPOSE.merchant, { bid: bookingId, shopId } satisfies MerchantPayload, "7d");
export const verifyMerchantLink = (t: string | null | undefined) => verifyToken<MerchantPayload>(t, PURPOSE.merchant);

export const signShopBind = (shopId: string, expiresIn = "7d") => signToken(PURPOSE.bind, { shopId } satisfies BindPayload, expiresIn);
export const verifyShopBind = (t: string | null | undefined) => verifyToken<BindPayload>(t, PURPOSE.bind);
