import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/core/db";
import { env } from "@/core/env";
import { fail, handle } from "@/core/http";
import { assertProviderAccess } from "@/core/provider";
import { getSessionUser } from "@/core/session";
import { orderFullInclude, toRentalOrderView } from "@/scenes/rental/domain/order";
import { verifyRentalMerchantLink } from "@/scenes/rental/domain/tokens";

/** 查询单笔看房/租房意向单最新状态（仅本人或该订单所属商户成员可查看） */
export const GET = handle(async (req: NextRequest, context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  const user = await getSessionUser();
  if (!user) throw fail(401, "no_session", "请先刷新页面建立会话");

  const order = await db.propertyOrder.findUnique({ where: { id }, include: orderFullInclude });
  if (!order) throw fail(404, "not_found", "意向单不存在");

  const sig = await verifyRentalMerchantLink(req.nextUrl.searchParams.get("t"));
  const sigOk = Boolean(sig && sig.oid === order.id && sig.providerId === order.providerId);
  if (env().demo && sigOk) {
    return NextResponse.json({ role: "merchant", order: toRentalOrderView(order, { forMerchant: true }) });
  }

  const member = await db.providerMember.findFirst({
    where: { providerId: order.providerId, userId: user.id, active: true },
    select: { id: true },
  });
  if (member) {
    return NextResponse.json({ role: "merchant", order: toRentalOrderView(order, { forMerchant: true }) });
  }

  if (order.userId === user.id) {
    return NextResponse.json({ role: "user", order: toRentalOrderView(order) });
  }

  // 非本人且非该商户成员：走强鉴权并记录 auth.cross_provider_denied 审计日志
  await assertProviderAccess({
    providerId: order.providerId,
    userId: user.id,
    targetType: "PropertyOrder",
    targetId: order.id,
    action: "order.view",
    ip: req.headers.get("x-forwarded-for")?.split(",")[0] ?? null,
  });

  return NextResponse.json({ role: "merchant", order: toRentalOrderView(order, { forMerchant: true }) });
});
