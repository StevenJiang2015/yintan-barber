import { NextResponse, type NextRequest } from "next/server";
import { clientIp, fail, handle } from "@/core/http";
import { assertProviderAccess } from "@/core/provider";
import { getSessionUser } from "@/core/session";
import { listMerchantProperties } from "@/scenes/rental/domain/merchant-properties";

/** 商户「我的房源」列表（含在架/下架状态、售价/日租底价、视频标记与私域链接） */
export const GET = handle(async (req: NextRequest) => {
  const user = await getSessionUser();
  if (!user) throw fail(401, "no_session", "请先刷新页面建立会话");

  const providerId = req.nextUrl.searchParams.get("providerId")?.trim();
  if (!providerId) throw fail(400, "bad_request", "缺少 providerId");

  const access = await assertProviderAccess({
    providerId,
    userId: user.id,
    targetType: "Provider",
    targetId: providerId,
    action: "property.merchant_list",
    ip: clientIp(req),
  });

  const properties = await listMerchantProperties(
    providerId,
    access.role === "STAFF" ? { createdByMemberId: access.id } : undefined,
  );
  return NextResponse.json({ properties });
});
