import { NextResponse } from "next/server";
import { z } from "zod";
import { env } from "@/lib/env";
import { fail, handle, parseBody } from "@/lib/http";
import { merchantAccess } from "@/lib/merchant";
import { transition } from "@/lib/booking/service";
import { handlers } from "@/lib/booking/handlers";
import { processDueJobs } from "@/lib/jobs";

/** 演示“快进”：立即触发到店提醒 / 自动完成 / 超时过期（仅 DEMO_MODE=true 开放） */
export const POST = handle(async (req: Request) => {
  if (!env().demo) throw fail(404, "not_found", "Not Found");
  const { bookingId, step, t } = await parseBody(
    req,
    z.object({ bookingId: z.string(), step: z.enum(["remind", "complete", "expire"]), t: z.string().optional() }),
  );
  const access = await merchantAccess(bookingId, t);
  if (!access.ok) throw fail(403, "forbidden", "无权操作");
  if (step === "remind") await handlers.remind_user({ bookingId, kind: "2h" });
  else await transition(bookingId, step, "system");
  await processDueJobs();
  return NextResponse.json({ ok: true });
});
