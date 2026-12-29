import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/core/db";
import { clientIp, fail, handle, parseBody } from "@/core/http";
import { writeAuditLog } from "@/core/provider";
import { getOrCreateUser } from "@/core/session";
import { RENTAL_SCENE_ID } from "@/scenes/rental/cards";
import { verifyRentalBind } from "@/scenes/rental/domain/tokens";

/** 房产商户零密码绑定：用 `npm run rental:merchant:link` 生成的 7 天令牌在微信中打开即可绑定 */
export const POST = handle(async (req: Request) => {
  const { token } = await parseBody(req, z.object({ token: z.string().min(1) }));
  const payload = await verifyRentalBind(token);
  if (!payload) throw fail(400, "invalid", "绑定链接无效或已过期");

  const provider = await db.provider.findFirst({
    where: { id: payload.providerId, sceneId: RENTAL_SCENE_ID, status: "ACTIVE" },
    select: { id: true, name: true },
  });
  if (!provider) throw fail(404, "not_found", "目标商户不存在或已停用");

  const user = await getOrCreateUser();
  const { member, staffName, preservedOwner, skippedStaffBind } = await db.$transaction(async (tx) => {
    const existing = await tx.providerMember.findUnique({
      where: { providerId_userId: { providerId: provider.id, userId: user.id } },
      select: { id: true, role: true },
    });
    // 防误降级与防误绑：已是该商户 OWNER 的账号打开 STAFF 链接时，保留 OWNER 身份且不写入 ViewingStaff.memberId
    const preservedOwner = existing?.role === "OWNER" && payload.role === "STAFF";
    const nextRole = preservedOwner ? "OWNER" : payload.role;

    const upserted = await tx.providerMember.upsert({
      where: { providerId_userId: { providerId: provider.id, userId: user.id } },
      create: {
        providerId: provider.id,
        userId: user.id,
        role: nextRole,
        openid: user.openid ?? undefined,
        active: true,
      },
      update: {
        role: nextRole,
        openid: user.openid ?? undefined,
        active: true,
      },
    });

    let boundStaffName: string | undefined;
    let skipped = false;
    if (payload.staffId) {
      if (preservedOwner) {
        skipped = true;
      } else {
        const target = await tx.viewingStaff.findFirst({
          where: { id: payload.staffId, providerId: provider.id },
          select: { id: true, name: true, memberId: true },
        });
        if (!target) throw fail(404, "not_found", "绑定的带看顾问不存在");
        if (target.memberId && target.memberId !== upserted.id) {
          throw fail(409, "staff_already_bound", `顾问「${target.name}」已绑定其他成员账号，请联系店长核实`);
        }
        const otherBound = await tx.viewingStaff.findFirst({
          where: { providerId: provider.id, memberId: upserted.id, id: { not: target.id } },
          select: { id: true, name: true },
        });
        if (otherBound) {
          throw fail(409, "member_already_bound", `当前账号已绑定顾问「${otherBound.name}」，不能重复绑定多位顾问`);
        }
        await tx.viewingStaff.update({
          where: { id: target.id },
          data: { memberId: upserted.id },
        });
        boundStaffName = target.name;
      }
    }

    return { member: upserted, staffName: boundStaffName, preservedOwner, skippedStaffBind: skipped };
  });

  await writeAuditLog({
    providerId: provider.id,
    actorId: user.id,
    actorRole: "merchant",
    action: "merchant.member_bound",
    targetType: "ProviderMember",
    targetId: member.id,
    result: "allow",
    diff: {
      role: member.role,
      userId: user.id,
      ...(preservedOwner ? { preservedOwner: true } : {}),
      ...(skippedStaffBind ? { skippedStaffBind: true } : {}),
      ...(payload.staffId && staffName ? { staffId: payload.staffId, staffName } : {}),
    },
    ip: clientIp(req),
  });

  return NextResponse.json({
    ok: true,
    provider,
    role: member.role,
    staffName,
    preservedOwner,
    skippedStaffBind,
    wechat: Boolean(user.openid),
  });
});
