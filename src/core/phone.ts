import { createHash, randomInt } from "node:crypto";
import { db } from "./db";
import { env } from "./env";
import { fail } from "./http";
import { MOCK_SMS_CODE, sendVerifyCode } from "./adapters/sms";
import type { Prisma } from "@/generated/prisma/client";

// 通用身份能力：手机号验证码（发送、校验、限频）与展示打码。各场景在“确认提交”时按需调用。

const hashCode = (phone: string, code: string) => createHash("sha256").update(`${phone}:${code}:${env().TOKEN_SECRET}`).digest("hex");

export function maskPhone(phone?: string | null) {
  return phone ? `${phone.slice(0, 3)}****${phone.slice(-4)}` : undefined;
}

export async function sendSmsCode(phone: string) {
  const since = new Date(Date.now() - 24 * 3600 * 1000);
  const recent = await db.smsCode.findMany({ where: { phone, createdAt: { gt: since } }, orderBy: { createdAt: "desc" } });
  if (recent[0] && Date.now() - recent[0].createdAt.getTime() < 60000) throw fail(429, "too_fast", "验证码已发送，请 60 秒后再试");
  if (recent.length >= 5) throw fail(429, "too_many", "今天获取验证码次数过多");
  const code = env().SMS_MODE === "mock" ? MOCK_SMS_CODE : String(randomInt(100000, 1000000));
  await db.smsCode.create({ data: { phone, codeHash: hashCode(phone, code), expiresAt: new Date(Date.now() + 5 * 60000) } });
  await sendVerifyCode(phone, code);
  return { mock: env().SMS_MODE === "mock" };
}

/** 在业务事务内校验验证码；错误次数单独提交（不随业务事务回滚） */
export async function verifySmsCode(tx: Prisma.TransactionClient, phone: string, code: string) {
  const row = await tx.smsCode.findFirst({ where: { phone, usedAt: null }, orderBy: { createdAt: "desc" } });
  if (!row || row.expiresAt < new Date()) throw fail(400, "code_expired", "验证码已过期，请重新获取");
  if (row.attempts >= 5) throw fail(400, "code_locked", "验证码错误次数过多，请重新获取");
  if (row.codeHash !== hashCode(phone, code)) {
    await db.smsCode.update({ where: { id: row.id }, data: { attempts: { increment: 1 } } });
    throw fail(400, "code_wrong", "验证码不正确");
  }
  await tx.smsCode.update({ where: { id: row.id }, data: { usedAt: new Date() } });
}

/** 验证码通过后绑定到用户（需在调用方事务内） */
export async function bindVerifiedPhone(tx: Prisma.TransactionClient, userId: string, phone: string, code: string) {
  await verifySmsCode(tx, phone, code);
  await tx.user.update({ where: { id: userId }, data: { phone } });
}
