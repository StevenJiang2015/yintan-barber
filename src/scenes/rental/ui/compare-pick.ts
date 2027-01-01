export const RENTAL_COMPARE_EVENT = "yb:rental:compare";
export const RENTAL_COMPARE_STORAGE = "yb:rental:pendingCompare";
export const RENTAL_VIEW_STORAGE = "yb:rental:pendingView";

export type PendingRentalCompare = {
  propertyIds: string[];
  intent?: "SALE" | "RENT";
  stayDays?: number;
};

export type PendingRentalView = {
  propertyId: string;
  title?: string;
};

/** 构造 /rental 与 /rental/listings 之间透传的查询串（强保 city / p / mode 双态隔离，支持可选 intent / communityId） */
export function buildRentalQuery(scope?: {
  city?: string | null;
  p?: string | null;
  mode?: string | null;
  intent?: string | null;
  communityId?: string | null;
  src?: string | null;
}): string {
  if (!scope) return "";
  const sp = new URLSearchParams();
  if (scope.city) sp.set("city", scope.city);
  if (scope.p) sp.set("p", scope.p);
  if (scope.mode === "buy" || scope.mode === "rent") sp.set("mode", scope.mode);
  if (scope.intent === "SALE" || scope.intent === "RENT" || scope.intent === "ALL") sp.set("intent", scope.intent);
  if (scope.communityId) sp.set("communityId", scope.communityId);
  if (scope.src) sp.set("src", scope.src);
  const s = sp.toString();
  return s ? `?${s}` : "";
}
