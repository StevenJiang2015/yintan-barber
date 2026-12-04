import { env } from "../env";

// 短信适配器：mock 模式验证码固定 123456、通知只打日志；aliyun 模式调用阿里云短信。
export const MOCK_SMS_CODE = "123456";

export async function sendVerifyCode(phone: string, code: string): Promise<void> {
  const e = env();
  if (e.SMS_MODE === "mock") {
    console.info(`[sms:mock] 验证码 ${code} -> ${phone}`);
    return;
  }
  await aliyunSend(phone, e.ALIYUN_SMS_TPL_CODE, { code });
}

export async function sendNotifySms(phone: string, text: string): Promise<void> {
  const e = env();
  if (e.SMS_MODE === "mock") {
    console.info(`[sms:mock] 通知 -> ${phone}: ${text}`);
    return;
  }
  // 正式模板变量需与阿里云审核通过的模板一致；这里约定模板含 ${content} 一个变量
  await aliyunSend(phone, e.ALIYUN_SMS_TPL_NOTIFY, { content: text.slice(0, 35) });
}

async function aliyunSend(phone: string, templateCode: string, params: Record<string, string>) {
  // TODO(上线前): 安装 @alicloud/dysmsapi20170525 并实现 SendSms。
  // 依赖：短信签名 + 模板审核通过（需企业/个体主体资质）。演示期保持 SMS_MODE=mock。
  void phone;
  void templateCode;
  void params;
  throw new Error("阿里云短信尚未接入：请保持 SMS_MODE=mock，或在 src/core/adapters/sms.ts 中实现 aliyunSend");
}
