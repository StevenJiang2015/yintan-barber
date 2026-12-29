import { NextResponse, after } from "next/server";
import { z } from "zod";
import { db } from "@/core/db";
import { env } from "@/core/env";
import { clientIp, fail, handle, parseBody } from "@/core/http";
import { assertProviderAccess } from "@/core/provider";
import { getSessionUser } from "@/core/session";
import { runDueJobs } from "@/scenes";
import { verifyRentalMerchantLink } from "@/scenes/rental/domain/tokens";
import { transitionPropertyOrder } from "@/scenes/rental/workflow";

const bodySchema = z.object({
  action: z.enum(["cancel", "confirm", "reject", "check_in", "complete"]),
  rejectReason: z.string().max(80).optional(),
  note: z.string().max(120).optional(),
  token: z.string().optional(),
});

/** 意向单状态流转接口：用户可取消本人订单；商户动作强校验 assertProviderAccess 防止跨商户越权 */
export const POST = handle(async (req: Request, context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  const input = await parseBody(req, bodySchema);
  const user = await getSessionUser();
  if (!user) throw fail(401, "no_session", "请先刷新页面建立会话");

  const order = await db.propertyOrder.findUnique({
    where: { id },
    select: { id: true, userId: true, providerId: true, status: true, handledByMemberId: true },
  });
  if (!order) throw fail(404, "not_found", "意向单不存在");

  let actor: "user" | "merchant";
  let handledByMemberId: string | undefined;
  if (input.action === "cancel" && order.userId === user.id && !input.token) {
    actor = "user";
  } else {
    const sig = await verifyRentalMerchantLink(input.token);
    const sigOk = Boolean(sig && sig.oid === order.id && sig.providerId === order.providerId);
    if (!(env().demo && sigOk)) {
      const access = await assertProviderAccess({
        providerId: order.providerId,
        userId: user.id,
        targetType: "PropertyOrder",
        targetId: order.id,
        action: `order.${input.action}`,
        ip: clientIp(req),
      });
      // 非待确认单若已由其他顾问接手，STAFF 无权越权操作（OWNER 仍可代办）
      if (
        access.role === "STAFF" &&
        order.status !== "PENDING" &&
        order.handledByMemberId &&
        order.handledByMemberId !== access.id
      ) {
        throw fail(403, "forbidden", "该订单由其他顾问跟进，无权操作");
      }
      handledByMemberId = access.id;
    }
    actor = "merchant";
  }

  const updated = await transitionPropertyOrder({
    orderId: order.id,
    action: input.action,
    actor,
    opts: { rejectReason: input.rejectReason, note: input.note, handledByMemberId },
  });

  after(() => runDueJobs());
  return NextResponse.json({ order: updated });
});
