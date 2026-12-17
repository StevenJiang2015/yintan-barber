import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/core/db";
import { env } from "@/core/env";
import { fail, handle } from "@/core/http";
import { assertProviderAccess, writeAuditLog } from "@/core/provider";
import { getSessionUser } from "@/core/session";
import { verifyRentalMerchantLink } from "@/scenes/rental/domain/tokens";

const bodySchema = z.object({ token: z.string().optional() });

/** 商户按需查看客户完整手机号：强鉴权 + 必写 AuditLog(order.view_phone) */
export const POST = handle(async (req: Request, context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  const user = await getSessionUser();
  if (!user) throw fail(401, "no_session", "请先刷新页面建立会话");

  const rawBody = await req.json().catch(() => ({}));
  const parsed = bodySchema.safeParse(rawBody ?? {});
  const token = parsed.success ? parsed.data.token : undefined;

  const order = await db.propertyOrder.findUnique({
    where: { id },
    select: {
      id: true,
      orderNo: true,
      providerId: true,
      user: { select: { phone: true } },
    },
  });
  if (!order) throw fail(404, "not_found", "意向单不存在");

  const ip = req.headers.get("x-forwarded-for")?.split(",")[0] ?? null;
  const sig = await verifyRentalMerchantLink(token);
  const sigOk = Boolean(sig && sig.oid === order.id && sig.providerId === order.providerId);

  if (!(env().demo && sigOk)) {
    await assertProviderAccess({
      providerId: order.providerId,
      userId: user.id,
      targetType: "PropertyOrder",
      targetId: order.id,
      action: "order.view_phone",
      ip,
    });
  }

  await writeAuditLog({
    providerId: order.providerId,
    actorId: user.id,
    actorRole: "merchant",
    action: "order.view_phone",
    targetType: "PropertyOrder",
    targetId: order.id,
    result: "allow",
    diff: { orderNo: order.orderNo, viaDemoSig: Boolean(env().demo && sigOk) },
    ip,
  });

  return NextResponse.json({ phone: order.user.phone ?? null });
});
