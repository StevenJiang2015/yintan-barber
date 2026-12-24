import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/core/db";
import { clientIp, fail, handle, parseBody } from "@/core/http";
import { assertProviderAccess } from "@/core/provider";
import { getSessionUser } from "@/core/session";
import {
  quickUpdateMerchantProperty,
  quickUpdatePropertySchema,
} from "@/scenes/rental/domain/merchant-properties";

/** 商户「我的房源」极简更新：一键上下架（重新上架强校验套餐额度）、改标题、改售价/日租 */
export const PATCH = handle(async (req: NextRequest, context: { params: Promise<{ id: string }> }) => {
  const user = await getSessionUser();
  if (!user) throw fail(401, "no_session", "请先刷新页面建立会话");

  const { id } = await context.params;
  const existing = await db.property.findUnique({
    where: { id },
    select: { id: true, providerId: true, createdByMemberId: true },
  });
  if (!existing) throw fail(404, "not_found", "房源不存在");

  const ip = clientIp(req);
  const access = await assertProviderAccess({
    providerId: existing.providerId,
    userId: user.id,
    targetType: "Property",
    targetId: existing.id,
    action: "property.quick_update",
    ip,
  });
  if (access.role === "STAFF" && existing.createdByMemberId !== access.id) {
    throw fail(403, "forbidden", "仅可修改自己发布的房源");
  }

  const patch = await parseBody(req, quickUpdatePropertySchema);
  const property = await quickUpdateMerchantProperty({
    propertyId: existing.id,
    providerId: existing.providerId,
    patch,
    actorId: user.id,
    ip,
  });
  return NextResponse.json({ property });
});
