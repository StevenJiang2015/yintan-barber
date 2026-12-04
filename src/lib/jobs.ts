import { db } from "./db";
import type { Prisma } from "@/generated/prisma/client";

// 可移植异步任务：业务事务内写入 Job 表；即时任务由 after() 立刻处理，延时任务由每分钟一次的 /api/cron/tick 兜底。
// Vercel（Cron / cron-job.org）与阿里云（Linux cron / 循环容器）都只需定时请求 tick 接口。

export type JobType = "notify" | "merchant_reminder" | "expire_booking" | "remind_user" | "auto_complete";
type Db = typeof db | Prisma.TransactionClient;

const MAX_ATTEMPTS = 5;

export async function enqueue(tx: Db, type: JobType, payload: Record<string, unknown>, runAt = new Date()) {
  return tx.job.create({ data: { type, payload: payload as Prisma.InputJsonValue, runAt } });
}

/** 作废某个预约尚未执行的任务（取消/拒绝后不再提醒）。处理器执行前也会重新检查状态，这里只是优化。 */
export async function cancelBookingJobs(tx: Db, bookingId: string, types: JobType[]) {
  await tx.job.updateMany({
    where: { status: "QUEUED", type: { in: types }, payload: { path: ["bookingId"], equals: bookingId } },
    data: { status: "CANCELLED" },
  });
}

type ClaimedJob = { id: string; type: JobType; payload: Record<string, unknown>; attempts: number };

export async function processDueJobs(limit = 20): Promise<{ done: number; failed: number }> {
  // 领取到期任务；同时回收 5 分钟前领取但未完成（进程崩溃）的任务。SKIP LOCKED 保证多实例不重复执行。
  const jobs = await db.$queryRaw<ClaimedJob[]>`
    UPDATE "Job" SET status = 'RUNNING', "lockedAt" = now(), attempts = attempts + 1
    WHERE id IN (
      SELECT id FROM "Job"
      WHERE (status = 'QUEUED' AND "runAt" <= now())
         OR (status = 'RUNNING' AND "lockedAt" < now() - interval '5 minutes')
      ORDER BY "runAt"
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING id, type, payload, attempts`;

  if (!jobs.length) return { done: 0, failed: 0 };
  const { handlers } = await import("./booking/handlers");
  let done = 0;
  let failed = 0;
  for (const job of jobs) {
    try {
      const handler = handlers[job.type];
      if (!handler) throw new Error(`未知任务类型 ${job.type}`);
      await handler(job.payload);
      await db.job.update({ where: { id: job.id }, data: { status: "DONE", lastError: null } });
      done++;
    } catch (e) {
      failed++;
      const msg = e instanceof Error ? e.message : String(e);
      console.error(`[jobs] ${job.type} ${job.id} 第 ${job.attempts} 次失败: ${msg}`);
      const giveUp = job.attempts >= MAX_ATTEMPTS;
      await db.job.update({
        where: { id: job.id },
        data: {
          status: giveUp ? "FAILED" : "QUEUED",
          lastError: msg,
          runAt: giveUp ? undefined : new Date(Date.now() + 2 ** job.attempts * 60000), // 指数退避：2、4、8、16 分钟
        },
      });
    }
  }
  return { done, failed };
}
