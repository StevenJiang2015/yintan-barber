import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { db } from "@/core/db";
import { clientIp, fail, handle, parseBody } from "@/core/http";
import { assertProviderAccess } from "@/core/provider";
import { getSessionUser } from "@/core/session";
import type { RentalDraftPayload } from "@/scenes/rental/domain/draft-extract";
import { publishListingDraft } from "@/scenes/rental/domain/draft-publish";

const publishSchema = z.object({
  draftPayload: z.record(z.string(), z.unknown()).optional(),
});

/** 人工 10 秒核对确认正式上架（支持附带最后修改字段，事务内 FOR UPDATE 幂等发布） */
export const POST = handle(async (req: NextRequest, context: { params: Promise<{ id: string }> }) => {
  const user = await getSessionUser();
  if (!user) throw fail(401, "no_session", "请先刷新页面建立会话");

  const { id } = await context.params;
  const draft = await db.rentalListingDraft.findUnique({
    where: { id },
    select: { id: true, providerId: true, createdByUserId: true },
  });
  if (!draft) throw fail(404, "not_found", "草稿不存在");

  const ip = clientIp(req);
  const access = await assertProviderAccess({
    providerId: draft.providerId,
    userId: user.id,
    targetType: "RentalListingDraft",
    targetId: draft.id,
    action: "draft.publish",
    ip,
  });
  if (access.role === "STAFF" && draft.createdByUserId !== user.id) {
    throw fail(403, "forbidden", "仅可发布自己创建的录房草稿");
  }

  const body = await parseBody(req, publishSchema);
  const result = await publishListingDraft({
    draftId: draft.id,
    providerId: draft.providerId,
    userId: user.id,
    memberId: access.id,
    overrides: body.draftPayload as Partial<RentalDraftPayload> | undefined,
    ip,
  });

  return NextResponse.json(result);
});
