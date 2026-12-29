import { NextResponse, after } from "next/server";
import { z } from "zod";
import { fail, handle, parseBody } from "@/core/http";
import { checkRateLimit } from "@/core/quota";
import { getSessionUser } from "@/core/session";
import { runDueJobs } from "@/scenes";
import { createPropertyOrder } from "@/scenes/rental/domain/order";

const bodySchema = z.object({
  token: z.string().min(10),
  idempotencyKey: z.string().min(8).max(64),
  phone: z.string().regex(/^1[3-9]\d{9}$/, "请输入正确的手机号").optional(),
  code: z.string().regex(/^\d{6}$/, "验证码为 6 位数字").optional(),
  agree: z.literal(true, { error: "请先同意隐私说明" }),
});

/** 提交看房预约或按天租房意向单：只接受确认卡 HMAC 签名令牌，不信任前端传入价格/日期 */
export const POST = handle(async (req: Request) => {
  const input = await parseBody(req, bodySchema);
  const user = await getSessionUser();
  if (!user) throw fail(401, "no_session", "会话已失效，请刷新页面");
  await checkRateLimit(`rental-order:${user.id}`, 6, 60_000);
  const result = await createPropertyOrder({
    user,
    token: input.token,
    idempotencyKey: input.idempotencyKey,
    phone: input.phone,
    code: input.code,
  });
  after(() => runDueJobs());
  return NextResponse.json(result);
});
