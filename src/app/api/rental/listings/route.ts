import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/core/db";
import { clientIp, handle } from "@/core/http";
import { checkRateLimit } from "@/core/quota";
import { resolveRentalScope } from "@/scenes/rental";
import { RENTAL_SCENE_ID } from "@/scenes/rental/cards";
import { DEFAULT_CITY_ID, queryRentalListings } from "@/scenes/rental/domain/discovery";

/** 确定性 0-Token 房源库筛选接口（强绑 city / p 私域隔离；私域态权威推导 Provider.cityId） */
export const GET = handle(async (req: NextRequest) => {
  await checkRateLimit(`listings:ip:${clientIp(req)}`, 60, 60_000);
  const sp = req.nextUrl.searchParams;
  const scope = resolveRentalScope({
    city: sp.get("city") ?? undefined,
    p: sp.get("p") ?? undefined,
    mode: sp.get("mode") ?? undefined,
  });

  const providerRow = scope.providerId
    ? await db.provider.findFirst({
        where: { id: scope.providerId, sceneId: RENTAL_SCENE_ID, status: "ACTIVE" },
        select: { cityId: true },
      })
    : null;
  const effectiveCityId = providerRow?.cityId || scope.cityId || DEFAULT_CITY_ID;

  const rawIntent = (sp.get("intent") ?? "").toUpperCase();
  const intent: "SALE" | "RENT" | "ALL" =
    rawIntent === "SALE" || rawIntent === "RENT" || rawIntent === "ALL"
      ? rawIntent
      : scope.mode === "buy"
        ? "SALE"
        : scope.mode === "rent"
          ? "RENT"
          : "ALL";

  const districtId = sp.get("districtId")?.trim().slice(0, 64) || undefined;
  const communityId = sp.get("communityId")?.trim().slice(0, 64) || undefined;
  const hasVideo = sp.get("hasVideo") === "1" || sp.get("hasVideo") === "true";
  const rawStayDays = sp.get("stayDays");
  const stayDays = rawStayDays ? Number(rawStayDays) : undefined;

  const data = await queryRentalListings({
    cityId: effectiveCityId,
    scopeProviderId: scope.providerId,
    intent,
    districtId,
    communityId,
    hasVideo: hasVideo || undefined,
    stayDays: Number.isFinite(stayDays) ? stayDays : undefined,
  });

  return NextResponse.json(data);
});
