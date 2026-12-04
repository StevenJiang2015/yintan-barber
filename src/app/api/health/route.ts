import { NextResponse, connection } from "next/server";
import { db } from "@/core/db";

/** 健康检查：数据库连通 + 会话时区必须为 UTC（@prisma/adapter-pg 的前提，否则预约时间会偏移） */
export async function GET() {
  await connection(); // 保持动态，不在构建期预渲染
  try {
    const [{ tz }] = await db.$queryRaw<{ tz: string }[]>`SELECT current_setting('TimeZone') AS tz`;
    const tzOk = tz === "UTC" || tz === "Etc/UTC" || tz === "GMT";
    return NextResponse.json({ ok: tzOk, db: "up", timezone: tz, ...(tzOk ? {} : { error: "数据库时区必须为 UTC，请执行 prisma migrate deploy" }) }, { status: tzOk ? 200 : 500 });
  } catch {
    return NextResponse.json({ ok: false, db: "down" }, { status: 503 });
  }
}
