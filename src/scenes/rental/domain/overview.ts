import { db } from "@/core/db";
import { loadEntitlement, type EntitlementState } from "@/core/plan";
import { peekQuota } from "@/core/quota";
import { todaySh } from "@/core/time";
import { getVideoUsage } from "./media-play";

export type MerchantOverview = {
  providerId: string;
  providerName: string;
  plan: "BASIC" | "STANDARD" | "TEAM";
  planLabel: string;
  state: EntitlementState;
  planExpiresAt: string | null;
  daysLeft: number | null;
  activeProperties: number;
  totalProperties: number;
  activePropertiesLimit: number;
  activeStaff: number;
  staffLimit: number;
  videoUsedMb: number;
  videoLimitMb: number;
  aiCompareUsedToday: number;
  aiCompareLimitDay: number;
  pendingDrafts: number;
};

const PLAN_LABELS: Record<"BASIC" | "STANDARD" | "TEAM", string> = {
  BASIC: "个人/夫妻版",
  STANDARD: "门店标准版",
  TEAM: "团队进阶版",
};

/** 商户工作台顶部「套餐与用量条」聚合数据（零额外表，直接汇总现网权益与实时桶） */
export async function getMerchantOverview(providerId: string, now = new Date()): Promise<MerchantOverview | null> {
  const [provider, ent, activeProperties, totalProperties, activeStaff, videoUsage, aiCompareUsedToday, pendingDrafts] =
    await Promise.all([
      db.provider.findUnique({ where: { id: providerId }, select: { id: true, name: true, planExpiresAt: true } }),
      loadEntitlement(providerId, db, now),
      db.property.count({ where: { providerId, active: true } }),
      db.property.count({ where: { providerId } }),
      db.viewingStaff.count({ where: { providerId, active: true } }),
      getVideoUsage(providerId, now),
      peekQuota(`ai:compare:${todaySh(now)}:p:${providerId}`),
      db.rentalListingDraft.count({
        where: { providerId, status: { in: ["QUEUED", "EXTRACTING", "READY", "FAILED"] } },
      }),
    ]);

  if (!provider || !ent) return null;

  return {
    providerId: provider.id,
    providerName: provider.name,
    plan: ent.plan,
    planLabel: PLAN_LABELS[ent.plan],
    state: ent.state,
    planExpiresAt: provider.planExpiresAt ? provider.planExpiresAt.toISOString() : null,
    daysLeft: ent.daysLeft,
    activeProperties,
    totalProperties,
    activePropertiesLimit: ent.limits.activeProperties,
    activeStaff,
    staffLimit: ent.limits.staff,
    videoUsedMb: videoUsage?.usedMb ?? 0,
    videoLimitMb: ent.limits.videoMbMonth,
    aiCompareUsedToday,
    aiCompareLimitDay: ent.limits.aiCompareDay,
    pendingDrafts,
  };
}
