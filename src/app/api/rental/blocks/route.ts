import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { clientIp, fail, handle, parseBody } from "@/core/http";
import { assertProviderAccess, writeAuditLog } from "@/core/provider";
import { getSessionUser } from "@/core/session";
import { createRentalBlock, listRentalBlocks } from "@/scenes/rental/domain/availability";
import { formatIsoDateUtc } from "@/scenes/rental/domain/config";

const createBlockSchema = z.object({
  providerId: z.string().trim().min(1).max(64),
  unitId: z.string().trim().min(1).max(64),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "开始日期格式应为 YYYY-MM-DD"),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "结束日期格式应为 YYYY-MM-DD"),
  reason: z.string().trim().max(80).optional(),
});

/** 列出指定商户可租物理套间与当前/未来线下锁档 */
export const GET = handle(async (req: NextRequest) => {
  const user = await getSessionUser();
  if (!user) throw fail(401, "no_session", "请先刷新页面建立会话");

  const providerId = req.nextUrl.searchParams.get("providerId")?.trim();
  if (!providerId) throw fail(400, "bad_request", "缺少 providerId 参数");

  const access = await assertProviderAccess({
    providerId,
    userId: user.id,
    targetType: "Provider",
    targetId: providerId,
    action: "block.list",
    ip: clientIp(req),
  });

  const data = await listRentalBlocks(
    providerId,
    access.role === "STAFF" ? { createdByMemberId: access.id } : undefined,
  );
  return NextResponse.json(data);
});

/** 商户创建线下占档（FOR UPDATE 行锁防与 STAY 订单或已有锁档冲突，并记审计日志） */
export const POST = handle(async (req: Request) => {
  const user = await getSessionUser();
  if (!user) throw fail(401, "no_session", "请先刷新页面建立会话");

  const input = await parseBody(req, createBlockSchema);
  const ip = clientIp(req);

  const access = await assertProviderAccess({
    providerId: input.providerId,
    userId: user.id,
    targetType: "RentalUnit",
    targetId: input.unitId,
    action: "block.manual_hold",
    ip,
  });

  const created = await createRentalBlock({
    providerId: input.providerId,
    unitId: input.unitId,
    startDate: input.startDate,
    endDate: input.endDate,
    reason: input.reason,
    createdByMemberId: access.id,
  });

  const block = {
    id: created.id,
    providerId: created.providerId,
    unitId: created.unitId,
    startDate: formatIsoDateUtc(created.startDate),
    endDate: formatIsoDateUtc(created.endDate),
    reason: created.reason,
    createdAt: created.createdAt.toISOString(),
  };

  await writeAuditLog({
    providerId: input.providerId,
    actorId: user.id,
    actorRole: "merchant",
    action: "block.manual_hold",
    targetType: "RentalBlock",
    targetId: created.id,
    result: "allow",
    diff: {
      unitId: block.unitId,
      startDate: block.startDate,
      endDate: block.endDate,
      reason: block.reason,
    },
    ip,
  });

  return NextResponse.json({ block }, { status: 201 });
});
