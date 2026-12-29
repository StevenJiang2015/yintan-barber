import { NextResponse, type NextRequest } from "next/server";
import { clientIp, fail, handle } from "@/core/http";
import { assertProviderAccess } from "@/core/provider";
import { getSessionUser } from "@/core/session";
import { getMerchantOverview } from "@/scenes/rental/domain/overview";

/** 商户工作台顶部「套餐与用量条」数据 */
export const GET = handle(async (req: NextRequest) => {
  const user = await getSessionUser();
  if (!user) throw fail(401, "no_session", "请先刷新页面建立会话");

  const providerId = req.nextUrl.searchParams.get("providerId")?.trim();
  if (!providerId) throw fail(400, "bad_request", "缺少 providerId");

  await assertProviderAccess({
    providerId,
    userId: user.id,
    targetType: "Provider",
    targetId: providerId,
    action: "merchant.overview.read",
    ip: clientIp(req),
  });

  const overview = await getMerchantOverview(providerId);
  if (!overview) throw fail(404, "not_found", "商户不存在");
  return NextResponse.json({ overview });
});
