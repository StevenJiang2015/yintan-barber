import { db } from "./db";
import type { Prisma } from "@/generated/prisma/client";

// 可移植异步任务：业务事务内写入 Job 表；即时任务由 after() 立刻处理，延时任务由每分钟一次的 /api/cron/tick 兜底。
// 核心只负责领取、执行、重试；任务类型与处理器由场景注册，类型名统一为 "<sceneId>.<name>"（如 haircut.notify）。

export type JobPayload = Record<string, unknown>;
export type JobHandler = (payload: JobPayload) => Promise<void>;
export type JobHandlerMap = Readonly<Record<string, JobHandler>>;
type Db = typeof db | Prisma.TransactionClient;

const MAX_ATTEMPTS = 5;

export async function enqueue(tx: Db, type: string, payload: JobPayload, runAt = new Date()) {
  return tx.job.create({ data: { type, payload: payload as Prisma.InputJsonValue, runAt } });
}

/** 作废尚未执行的任务（如取消订单后不再提醒）。处理器执行前也应重新检查业务状态，这里只是优化。 */
export async function cancelJobs(tx: Db, where: { types: readonly string[]; payloadKey: string; value: string }) {
  await tx.job.updateMany({
    where: { status: "QUEUED", type: { in: [...where.types] }, payload: { path: [where.payloadKey], equals: where.value } },
    data: { status: "CANCELLED" },
  });
}

/** 合并各场景的任务处理器，键名加上场景前缀并检查重复 */
export function buildJobHandlers(scenes: ReadonlyArray<{ id: string; jobHandlers?: JobHandlerMap }>): JobHandlerMap {
  const map: Record<string, JobHandler> = {};
  for (const scene of scenes) {
    for (const [name, handler] of Object.entries(scene.jobHandlers ?? {})) {
      const type = `${scene.id}.${name}`;
      if (map[type]) throw new Error(`重复的任务类型: ${type}`);
      map[type] = handler;
    }
  }
  return map;
}

type ClaimedJob = { id: string; type: string; payload: JobPayload; attempts: number };

export async function processDueJobs(handlers: JobHandlerMap, limit = 20): Promise<{ done: number; failed: number }> {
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

  let done = 0;
  let failed = 0;
  for (const job of jobs) {
    try {
      const handler = handlers[job.type];
      if (!handler) throw new Error(`未注册的任务类型 ${job.type}`);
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
