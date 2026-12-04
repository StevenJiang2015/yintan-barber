import { NextResponse } from "next/server";
import { unstable_rethrow } from "next/navigation";
import type { z } from "zod";

export class HttpError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

export function fail(status: number, code: string, message: string) {
  return new HttpError(status, code, message);
}

export async function parseBody<T extends z.ZodType>(req: Request, schema: T): Promise<z.infer<T>> {
  const json = await req.json().catch(() => null);
  const parsed = schema.safeParse(json);
  if (!parsed.success) throw fail(400, "bad_request", parsed.error.issues[0]?.message ?? "参数错误");
  return parsed.data;
}

/** 统一错误处理：业务错误返回 {error, message}，未知错误记录日志 */
export function handle<A extends unknown[]>(fn: (...args: A) => Promise<Response>) {
  return async (...args: A) => {
    try {
      return await fn(...args);
    } catch (e) {
      unstable_rethrow(e); // 交还 Next.js 内部控制流错误（如预渲染中断），不能当作业务错误吞掉
      if (e instanceof HttpError) return NextResponse.json({ error: e.code, message: e.message }, { status: e.status });
      console.error("[api] unexpected error", e);
      return NextResponse.json({ error: "internal", message: "服务器开小差了，请稍后再试" }, { status: 500 });
    }
  };
}

const buckets = new Map<string, number[]>();
/** 简单的进程内限流（Serverless 下按实例计，演示期够用；生产多实例可换成数据库或 Redis） */
export function rateLimit(key: string, limit: number, windowMs: number) {
  const now = Date.now();
  const hits = (buckets.get(key) ?? []).filter((t) => now - t < windowMs);
  if (hits.length >= limit) throw fail(429, "rate_limited", "操作太频繁，请稍后再试");
  hits.push(now);
  buckets.set(key, hits);
}
