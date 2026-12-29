import { after, NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { db } from "@/core/db";
import { clientIp, fail, handle, parseBody } from "@/core/http";
import { enqueue } from "@/core/jobs";
import { assertProviderAccess } from "@/core/provider";
import { getSessionUser } from "@/core/session";
import { runDueJobs } from "@/scenes";

const retrySchema = z.object({
  merchantNote: z.string().trim().max(2000).optional(),
});

/** 补充文字说明并重新入队解析（仅允许 FAILED 或 READY） */
export const POST = handle(async (req: NextRequest, context: { params: Promise<{ id: string }> }) => {
  const user = await getSessionUser();
  if (!user) throw fail(401, "no_session", "请先刷新页面建立会话");

  const { id } = await context.params;
  const draft = await db.rentalListingDraft.findUnique({ where: { id } });
  if (!draft) throw fail(404, "not_found", "草稿不存在");

  const access = await assertProviderAccess({
    providerId: draft.providerId,
    userId: user.id,
    targetType: "RentalListingDraft",
    targetId: draft.id,
    action: "draft.retry",
    ip: clientIp(req),
  });
  if (access.role === "STAFF" && draft.createdByUserId !== user.id) {
    throw fail(403, "forbidden", "仅可重试自己创建的录房草稿");
  }

  if (draft.status !== "FAILED" && draft.status !== "READY") {
    throw fail(409, "invalid_state", "当前草稿状态不支持重试");
  }

  const body = await parseBody(req, retrySchema);
  await db.$transaction(async (tx) => {
    await tx.rentalListingDraft.update({
      where: { id: draft.id },
      data: {
        status: "QUEUED",
        errorMessage: null,
        ...(body.merchantNote !== undefined ? { merchantNote: body.merchantNote || null } : {}),
      },
    });
    await enqueue(tx, "rental.extract_listing_draft", { draftId: draft.id });
  });

  after(async () => {
    await runDueJobs(5).catch((err) => console.warn("[draft:retry] after runDueJobs failed", err));
  });

  return NextResponse.json({ ok: true, status: "QUEUED" });
});
