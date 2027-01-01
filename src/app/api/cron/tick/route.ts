import { NextResponse, type NextRequest } from "next/server";
import { env } from "@/core/env";
import { runPlanReminders } from "@/core/plan-reminder";
import { purgeExpiredQuotas } from "@/core/quota";
import { runVideoReconcile } from "@/core/video-reconcile";
import { runDueJobs } from "@/scenes";
import { purgeExpiredRentalEvents } from "@/scenes/rental/domain/events";

// 每分钟由外部触发：Vercel Hobby 用 cron-job.org（Header: Authorization: Bearer <CRON_SECRET>）；
// 阿里云用 Linux cron / docker compose 中的 cron 容器。
async function tick(req: NextRequest) {
  const auth = req.headers.get("authorization");
  const key = req.nextUrl.searchParams.get("key");
  const secret = env().CRON_SECRET;
  if (auth !== `Bearer ${secret}` && key !== secret) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const [result, purgedQuotas, purgedRentalEvents, planReminders, videoReconcile] = await Promise.all([
    runDueJobs(50),
    purgeExpiredQuotas(),
    purgeExpiredRentalEvents(),
    runPlanReminders(),
    runVideoReconcile(),
  ]);
  return NextResponse.json({ ok: true, ...result, purgedQuotas, purgedRentalEvents, planReminders, videoReconcile, at: new Date().toISOString() });
}

export const GET = tick;
export const POST = tick;
