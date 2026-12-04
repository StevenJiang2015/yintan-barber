import "dotenv/config";
import { signShopBind } from "../src/scenes/haircut/domain/tokens";

// 生成店主绑定链接（7 天有效）：在店主手机微信里打开即完成绑定，之后新预约通知会发到店主微信/手机。
async function main() {
  const shopId = process.argv[2] ?? "yintan-01";
  const token = await signShopBind(shopId);
  const base = (process.env.APP_BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");
  console.log(`店主绑定链接（${shopId}）：\n${base}/?mb=${encodeURIComponent(token)}`);
}
main();
