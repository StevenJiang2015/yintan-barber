import "dotenv/config";
import { postWecom } from "../src/core/adapters/notifier";
import { createSceneQrCode, wechatEnabled } from "../src/core/adapters/wechat";
import { db } from "../src/core/db";
import { RENTAL_SCENE_ID } from "../src/scenes/rental/cards";
import { signRentalBind } from "../src/scenes/rental/domain/tokens";

/**
 * 房产商户开通与物料工具：
 *   npm run rental:merchant:link -- provider-yintan-haian [OWNER|STAFF]
 *   [--wecom https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...]
 *   [--test-wecom]
 *   [--qr]
 */
async function main() {
  const args = process.argv.slice(2);
  let wecomArg: string | undefined;
  let testWecom = false;
  let createQr = false;
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--wecom" && args[i + 1]) {
      wecomArg = args[++i].trim();
    } else if (args[i] === "--test-wecom") {
      testWecom = true;
    } else if (args[i] === "--qr") {
      createQr = true;
    } else {
      positional.push(args[i]);
    }
  }

  const providerId = positional[0] ?? "provider-yintan-haian";
  const rawRole = (positional[1] ?? "OWNER").toUpperCase();
  const role: "OWNER" | "STAFF" = rawRole === "STAFF" ? "STAFF" : "OWNER";

  let provider = await db.provider.findFirst({
    where: { id: providerId, sceneId: RENTAL_SCENE_ID },
    select: { id: true, name: true, status: true, wecomWebhook: true },
  });
  if (!provider) {
    console.error(`❌ 未找到房产商户：${providerId}`);
    process.exit(1);
  }

  if (wecomArg) {
    if (!/^https:\/\/qyapi\.weixin\.qq\.com\/cgi-bin\/webhook\/send\?key=/.test(wecomArg)) {
      console.error("❌ --wecom 参数必须是合法的企业微信群机器人 Webhook 地址");
      process.exit(1);
    }
    provider = await db.provider.update({
      where: { id: provider.id },
      data: { wecomWebhook: wecomArg },
      select: { id: true, name: true, status: true, wecomWebhook: true },
    });
    console.log("✅ 已更新该商户的企业微信群机器人 Webhook。\n");
  }

  const base = (process.env.APP_BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");
  if (testWecom) {
    if (!provider.wecomWebhook) {
      console.error("❌ 当前商户尚未配置 wecomWebhook，请先传 --wecom <url>");
      process.exit(1);
    }
    await postWecom(
      provider.wecomWebhook,
      `🔔 [${provider.name}] 企微群接单通知联调成功！新看房/租房意向单将推送至此群。工作台：${base}/rental?m=list`,
    );
    console.log("✅ 已向该商户企微群发送测试通知，请核对群消息。\n");
  }

  const token = await signRentalBind(provider.id, role);
  const sceneStr = `rp:${provider.id}`;

  console.log(`商户：${provider.name}（${provider.id}，当前生成绑定角色=${role}，状态=${provider.status}）`);
  console.log(`企微提醒：${provider.wecomWebhook ? "已配置（新看房/租房单将秒级推送到群）" : "未配置（可用 --wecom <url> 绑定）"}`);
  console.log(`服务号带参码 scene_str：${sceneStr}\n`);
  console.log(`1. 商户零密码绑定链接（7 天有效，在微信中打开即可绑定；生产环境点击企微审批链接前需先绑定一次）：`);
  console.log(`   ${base}/rental?mb=${encodeURIComponent(token)}\n`);
  console.log(`2. 商户私域专属 H5 地址（仅展示本商户房源，严禁透出竞品，默认买卖看房优先）：`);
  console.log(`   ${base}/rental?p=${encodeURIComponent(provider.id)}`);
  console.log(`   ${base}/rental/listings?p=${encodeURIComponent(provider.id)}\n`);
  console.log(`3. 商户移动工作台（订单审批 / 线下锁档）：`);
  console.log(`   ${base}/rental?m=list`);
  console.log(`   ${base}/rental?m=blocks\n`);

  if (createQr) {
    if (!wechatEnabled()) {
      console.log("ℹ️  未开启微信服务号（WECHAT_MODE=off 或缺少 WECHAT_APPID/WECHAT_SECRET），暂无法请求微信永久二维码。");
    } else {
      const qr = await createSceneQrCode(sceneStr);
      console.log(`4. 统一服务号带参永久二维码（印刷门店桌牌/玻璃贴专用，扫码自动关注服务号并推送本店私域入口）：`);
      console.log(`   图片直链（可直接打开下载印刷）：${qr.imageUrl}`);
      console.log(`   原始二维码内容 URL：${qr.url}`);
    }
  } else {
    console.log(`💡 追加 --qr 参数可调用统一服务号接口生成「${sceneStr}」永久带参二维码印刷图。`);
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => db.$disconnect());
