import "dotenv/config";
import { db } from "../src/core/db";
import { RENTAL_SCENE_ID } from "../src/scenes/rental/cards";
import { signRentalBind } from "../src/scenes/rental/domain/tokens";

/**
 * 生成房产商户零密码绑定链接（7 天有效）与双态访问地址：
 *   npm run rental:merchant:link -- provider-yintan-haian [OWNER|STAFF]
 */
async function main() {
  const providerId = process.argv[2] ?? "provider-yintan-haian";
  const rawRole = (process.argv[3] ?? "OWNER").toUpperCase();
  const role: "OWNER" | "STAFF" = rawRole === "STAFF" ? "STAFF" : "OWNER";

  const provider = await db.provider.findFirst({
    where: { id: providerId, sceneId: RENTAL_SCENE_ID },
    select: { id: true, name: true, status: true },
  });
  if (!provider) {
    console.error(`❌ 未找到房产商户：${providerId}`);
    process.exit(1);
  }

  const token = await signRentalBind(provider.id, role);
  const base = (process.env.APP_BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");

  console.log(`商户：${provider.name}（${provider.id}，角色=${role}，状态=${provider.status}）\n`);
  console.log(`1. 商户零密码绑定链接（7 天有效，在微信中打开即可绑定）：`);
  console.log(`   ${base}/rental?mb=${encodeURIComponent(token)}\n`);
  console.log(`2. 商户私域专属获客链接（仅展示本商户房源，严禁透出竞品）：`);
  console.log(`   ${base}/rental?p=${encodeURIComponent(provider.id)}`);
  console.log(`   ${base}/rental/listings?p=${encodeURIComponent(provider.id)}\n`);
  console.log(`3. 商户移动工作台（订单审批 / 线下锁档）：`);
  console.log(`   ${base}/rental?m=list`);
  console.log(`   ${base}/rental?m=blocks`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => db.$disconnect());
