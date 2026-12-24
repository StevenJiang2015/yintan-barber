import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/core/db";
import { clientIp, fail, handle } from "@/core/http";
import { assertProviderAccess, listUserProviders } from "@/core/provider";
import { getSessionUser } from "@/core/session";
import { RENTAL_SCENE_ID, type ManagedProviderSummary, type RentalOrderView } from "@/scenes/rental/cards";
import { orderFullInclude, toRentalOrderView } from "@/scenes/rental/domain/order";

/** 已绑定房产商户的订单列表（待处理 / 进行中 / 最近历史；客户手机号一律脱敏） */
export const GET = handle(async (req: NextRequest) => {
  const user = await getSessionUser();
  if (!user) throw fail(401, "no_session", "请先刷新页面建立会话");

  const memberships = await listUserProviders(user.id, RENTAL_SCENE_ID);
  const linkedStaff = memberships.length
    ? await db.viewingStaff.findMany({
        where: { memberId: { in: memberships.map((m) => m.id) } },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { memberId: true, name: true },
      })
    : [];
  const staffNameByMemberId = new Map<string, string>();
  for (const s of linkedStaff) {
    if (s.memberId && !staffNameByMemberId.has(s.memberId)) {
      staffNameByMemberId.set(s.memberId, s.name);
    }
  }
  const providers: ManagedProviderSummary[] = memberships.map((m) => ({
    id: m.provider.id,
    name: m.provider.name,
    role: m.role,
    ...(staffNameByMemberId.has(m.id) ? { staffName: staffNameByMemberId.get(m.id) } : {}),
  }));

  const requestedProviderId = req.nextUrl.searchParams.get("providerId")?.trim() || undefined;
  const ip = clientIp(req);

  let targetProviderIds: string[];
  if (requestedProviderId) {
    // 显式指定 providerId 时强校验成员归属，跨商户试探自动记入 AuditLog 并抛 403
    await assertProviderAccess({
      providerId: requestedProviderId,
      userId: user.id,
      targetType: "Provider",
      targetId: requestedProviderId,
      action: "merchant.orders.list",
      ip,
    });
    targetProviderIds = [requestedProviderId];
  } else {
    if (!providers.length) {
      throw fail(403, "forbidden", "当前账号尚未绑定房产商户");
    }
    targetProviderIds = providers.map((p) => p.id);
  }

  const [pendingRows, activeRows, historyRows] = await Promise.all([
    db.propertyOrder.findMany({
      where: { providerId: { in: targetProviderIds }, status: "PENDING" },
      include: orderFullInclude,
      orderBy: { createdAt: "desc" },
      take: 50,
    }),
    db.propertyOrder.findMany({
      where: { providerId: { in: targetProviderIds }, status: { in: ["CONFIRMED", "CHECKED_IN"] } },
      include: orderFullInclude,
      orderBy: { createdAt: "desc" },
      take: 50,
    }),
    db.propertyOrder.findMany({
      where: {
        providerId: { in: targetProviderIds },
        status: { in: ["COMPLETED", "REJECTED", "EXPIRED", "CANCELLED"] },
      },
      include: orderFullInclude,
      orderBy: { updatedAt: "desc" },
      take: 30,
    }),
  ]);

  const toView = (row: (typeof pendingRows)[number]): RentalOrderView => toRentalOrderView(row, { forMerchant: true });

  return NextResponse.json({
    providers,
    pending: pendingRows.map(toView),
    active: activeRows.map(toView),
    history: historyRows.map(toView),
  });
});
