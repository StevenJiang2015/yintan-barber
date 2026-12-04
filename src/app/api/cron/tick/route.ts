import { NextResponse, type NextRequest } from "next/server";
import { env } from "@/lib/env";
import { processDueJobs } from "@/lib/jobs";

// 每分钟由外部触发：Vercel Hobby 用 cron-job.org（Header: Authorization: Bearer <CRON_SECRET>）；
// 阿里云用 Linux cron / docker compose 中的 cron 容器。
async function tick(req: NextRequest) {
  const auth = req.headers.get("authorization");
  const key = req.nextUrl.searchParams.get("key");
  const secret = env().CRON_SECRET;
  if (auth !== `Bearer ${secret}` && key !== secret) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const result = await processDueJobs(50);
  return NextResponse.json({ ok: true, ...result, at: new Date().toISOString() });
}

export const GET = tick;
export const POST = tick;
