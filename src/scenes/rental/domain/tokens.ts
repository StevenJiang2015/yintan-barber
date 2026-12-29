import { signToken, verifyToken } from "@/core/tokens";
import { RENTAL_SCENE_ID, type RentalIntent, type RentalOrderKind, type RentalViewingMode } from "../cards";

// 房产场景业务令牌：统一带 rental:* 前缀，杜绝与理发等其他场景混用。
const PURPOSE = {
  proposal: `${RENTAL_SCENE_ID}:proposal`,
  merchant: `${RENTAL_SCENE_ID}:merchant`,
  bind: `${RENTAL_SCENE_ID}:bind`,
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

export type RentalBindPayload = {
  providerId: string;
  role: "OWNER" | "STAFF";
  /** 可选：专属绑定至某位 ViewingStaff 顾问档案 */
  staffId?: string;
};

/** 提案确认令牌 15 分钟有效，锁死商户、房源、时间/日期与估算价 */
export const signRentalProposal = (p: RentalProposalPayload) => signToken(PURPOSE.proposal, p, "15m");
export const verifyRentalProposal = (t: string | null | undefined) =>
  verifyToken<RentalProposalPayload>(t, PURPOSE.proposal);

export const signRentalMerchantLink = (orderId: string, providerId: string) =>
  signToken(PURPOSE.merchant, { oid: orderId, providerId } satisfies RentalMerchantLinkPayload, "7d");
export const verifyRentalMerchantLink = (t: string | null | undefined) =>
  verifyToken<RentalMerchantLinkPayload>(t, PURPOSE.merchant);

/** 商户成员零密码绑定令牌（默认 7 天有效），与理发 haircut:bind 物理隔离 */
export const signRentalBind = (
  providerId: string,
  role: "OWNER" | "STAFF" = "OWNER",
  expiresIn = "7d",
  staffId?: string,
) =>
  signToken(
    PURPOSE.bind,
    { providerId, role, ...(staffId ? { staffId } : {}) } satisfies RentalBindPayload,
    expiresIn,
  );
export const verifyRentalBind = (t: string | null | undefined) =>
  verifyToken<RentalBindPayload>(t, PURPOSE.bind);
