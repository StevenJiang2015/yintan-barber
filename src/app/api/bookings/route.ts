import { NextResponse, after } from "next/server";
import { z } from "zod";
import { fail, handle, parseBody } from "@/core/http";
import { checkRateLimit } from "@/core/quota";
import { getSessionUser } from "@/core/session";
import { createBooking } from "@/scenes/haircut/domain/booking";
import { runDueJobs } from "@/scenes";

const body = z.object({
  token: z.string().min(10),
  idempotencyKey: z.string().min(8).max(64),
  phone: z.string().regex(/^1[3-9]\d{9}$/, "请输入正确的手机号").optional(),
  code: z.string().regex(/^\d{6}$/, "验证码为 6 位数字").optional(),
  agree: z.literal(true, { error: "请先同意隐私说明" }),
});

/** 创建预约：只接受确认卡上的签名令牌，不信任前端传来的时间/价格 */
export const POST = handle(async (req: Request) => {
  const input = await parseBody(req, body);
  const user = await getSessionUser();
  if (!user) throw fail(401, "no_session", "会话已失效，请刷新页面");
  await checkRateLimit(`book:${user.id}`, 5, 60000);
  const result = await createBooking({ user, token: input.token, idempotencyKey: input.idempotencyKey, phone: input.phone, code: input.code });
  after(() => runDueJobs()); // 立即通知店家，不必等定时任务
  return NextResponse.json(result);
});
