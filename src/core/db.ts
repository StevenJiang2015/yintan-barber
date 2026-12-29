import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@/generated/prisma/client";

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

function create() {
  const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL });
  return new PrismaClient({ adapter });
}

/** 每个进程复用一个连接池（Serverless 下请使用 Neon 的 -pooler 地址） */
export const db = globalForPrisma.prisma ?? create();
if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = db;

/** 递归提取 Prisma / @prisma/adapter-pg 嵌套异常（含不可枚举属性、cause、meta.driverAdapterError）的完整文本 */
export function collectErrorText(err: unknown): string {
  const parts: string[] = [];
  const seen = new WeakSet<object>();

  const walk = (val: unknown, depth: number) => {
    if (val === null || val === undefined || depth > 8) return;
    if (typeof val === "string" || typeof val === "number" || typeof val === "boolean") {
      parts.push(String(val));
      return;
    }
    if (typeof val !== "object") return;
    if (seen.has(val)) return;
    seen.add(val);

    if (Array.isArray(val)) {
      for (const item of val) walk(item, depth + 1);
      return;
    }

    for (const key of Object.getOwnPropertyNames(val)) {
      try {
        const v = (val as Record<string, unknown>)[key];
        if (typeof v !== "function") walk(v, depth + 1);
      } catch {
        // 忽略不可读属性
      }
    }
  };

  walk(err, 0);
  return parts.join(" ");
}
