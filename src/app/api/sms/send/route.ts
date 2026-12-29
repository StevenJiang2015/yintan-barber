import { NextResponse } from "next/server";
import { z } from "zod";
import { clientIp, handle, parseBody } from "@/core/http";
import { checkRateLimit } from "@/core/quota";
import { getOrCreateUser } from "@/core/session";
import { sendSmsCode } from "@/core/phone";

export const POST = handle(async (req: Request) => {
  const { phone } = await parseBody(req, z.object({ phone: z.string().regex(/^1[3-9]\d{9}$/, "请输入正确的手机号") }));
  const user = await getOrCreateUser();
  await checkRateLimit(`sms:${user.id}`, 5, 3600000);
  await checkRateLimit(`sms-ip:${clientIp(req)}`, 10, 3600000);
  return NextResponse.json(await sendSmsCode(phone));
});
