import { signToken, verifyToken } from "@/core/tokens";
import { RENTAL_SCENE_ID, type RentalIntent, type RentalOrderKind, type RentalViewingMode } from "../cards";

// 房产场景业务令牌：统一带 rental:* 前缀，杜绝与理发等其他场景混用。
const PURPOSE = {
  proposal: `${RENTAL_SCENE_ID}:proposal`,
  merchant: `${RENTAL_SCENE_ID}:merchant`,
} as const;

export type RentalProposalPayload = {
  uid: string;
  scopeKey: string;
  kind: RentalOrderKind;
  intent: RentalIntent;
  providerId: string;
  propertyId: string;
  // VIEWING 字段
  staffId?: string;
  viewingMode?: RentalViewingMode;
  startAt?: string;
  endAt?: string;
  // STAY 字段
  checkIn?: string;
  checkOut?: string;
  estPriceCents?: number;
  guests: number;
  remark?: string;
};

export type RentalMerchantLinkPayload = {
  oid: string;
  providerId: string;
};

/** 提案确认令牌 15 分钟有效，锁死商户、房源、时间/日期与估算价 */
export const signRentalProposal = (p: RentalProposalPayload) => signToken(PURPOSE.proposal, p, "15m");
export const verifyRentalProposal = (t: string | null | undefined) =>
  verifyToken<RentalProposalPayload>(t, PURPOSE.proposal);

export const signRentalMerchantLink = (orderId: string, providerId: string) =>
  signToken(PURPOSE.merchant, { oid: orderId, providerId } satisfies RentalMerchantLinkPayload, "7d");
export const verifyRentalMerchantLink = (t: string | null | undefined) =>
  verifyToken<RentalMerchantLinkPayload>(t, PURPOSE.merchant);
