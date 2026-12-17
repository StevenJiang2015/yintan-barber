import { NextResponse, type NextRequest } from "next/server";
import { env } from "@/core/env";
import { purgeExpiredQuotas } from "@/core/quota";
import { runDueJobs } from "@/scenes";

// 每分钟由外部触发：Vercel Hobby 用 cron-job.org（Header: Authorization: Bearer <CRON_SECRET>）；
// 阿里云用 Linux cron / docker compose 中的 cron 容器。
async function tick(req: NextRequest) {
  const auth = req.headers.get("authorization");
  const key = req.nextUrl.searchParams.get("key");
  const secret = env().CRON_SECRET;
  if (auth !== `Bearer ${secret}` && key !== secret) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const [result, purgedQuotas] = await Promise.all([runDueJobs(50), purgeExpiredQuotas()]);
  return NextResponse.json({ ok: true, ...result, purgedQuotas, at: new Date().toISOString() });
}

export const GET = tick;
export const POST = tick;
