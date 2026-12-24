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

/**
 * 可信客户端 IP：只读反向代理覆盖写入的 X-Real-IP（nginx `proxy_set_header X-Real-IP $remote_addr`，Vercel 平台同样注入）。
 * 绝不读 X-Forwarded-For 首段——nginx 的 $proxy_add_x_forwarded_for 会保留客户端自填值，可被伪造绕过限流。
 */
export function clientIp(req: Request): string {
  const ip = req.headers.get("x-real-ip")?.trim();
  return ip && ip.length <= 64 ? ip : "local";
}

export async function parseBody<T extends z.ZodType>(req: Request, schema: T): Promise<z.infer<T>> {
  const json = await req.json().catch(() => null);
  const parsed = schema.safeParse(json);
  if (!parsed.success) throw fail(400, "bad_request", parsed.error.issues[0]?.message ?? "参数错误");
  return parsed.data;
}

/**
 * 严格 JSON 请求体解析（防绕过前端上传文件或发送超大 body / chunked 垃圾流）：
 * - 校验 Content-Type 必须为 application/json（否则 415）
 * - 校验 Content-Length 与流式实际读取字节数均不得超过 maxBytes（否则 413）
 */
export async function parseJsonBodyWithLimit<T extends z.ZodType>(
  req: Request,
  schema: T,
  maxBytes: number,
): Promise<z.infer<T>> {
  const ct = (req.headers.get("content-type") ?? "").toLowerCase();
  if (!ct.includes("application/json")) {
    throw fail(415, "unsupported_media_type", "仅支持 JSON 文本请求，不支持上传文件");
  }
  const lenHeader = req.headers.get("content-length");
  if (lenHeader !== null) {
    const declared = Number(lenHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw fail(413, "payload_too_large", "请求内容过大");
    }
  }
  if (!req.body) {
    throw fail(400, "bad_request", "请求体不能为空");
  }
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw fail(413, "payload_too_large", "请求内容过大");
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(merged));
  } catch {
    throw fail(400, "bad_request", "JSON 格式错误");
  }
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
