import { NextResponse } from "next/server";
import { z } from "zod";
import { env } from "@/core/env";
import { fail, handle, parseBody } from "@/core/http";
import { merchantAccess } from "@/scenes/haircut/domain/merchant";
import { transition } from "@/scenes/haircut/domain/booking";
import { haircutJobHandlers } from "@/scenes/haircut/domain/handlers";
import { runDueJobs } from "@/scenes";

/** 演示“快进”：立即触发到店提醒 / 自动完成 / 超时过期（仅 DEMO_MODE=true 开放） */
export const POST = handle(async (req: Request) => {
  if (!env().demo) throw fail(404, "not_found", "Not Found");
  const { bookingId, step, t } = await parseBody(
    req,
    z.object({ bookingId: z.string(), step: z.enum(["remind", "complete", "expire"]), t: z.string().optional() }),
  );
  const access = await merchantAccess(bookingId, t);
  if (!access.ok) throw fail(403, "forbidden", "无权操作");
  if (step === "remind") await haircutJobHandlers.remind_user({ bookingId, kind: "2h" });
  else await transition(bookingId, step, "system");
  await runDueJobs();
  return NextResponse.json({ ok: true });
});
