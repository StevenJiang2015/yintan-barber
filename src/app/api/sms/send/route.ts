import { NextResponse } from "next/server";
import { z } from "zod";
import { handle, parseBody, rateLimit } from "@/lib/http";
import { getOrCreateUser } from "@/lib/session";
import { sendSmsCode } from "@/lib/booking/service";

export const POST = handle(async (req: Request) => {
  const { phone } = await parseBody(req, z.object({ phone: z.string().regex(/^1[3-9]\d{9}$/, "请输入正确的手机号") }));
  const user = await getOrCreateUser();
  rateLimit(`sms:${user.id}`, 5, 3600000);
  rateLimit(`sms-ip:${req.headers.get("x-forwarded-for")?.split(",")[0] ?? "local"}`, 10, 3600000);
  return NextResponse.json(await sendSmsCode(phone));
});
