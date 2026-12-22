import "dotenv/config";
import type { Prisma, ProviderPlan } from "../src/generated/prisma/client";
import { db } from "../src/core/db";
import { RENTAL_SCENE_ID } from "../src/scenes/rental/cards";
import { signRentalBind } from "../src/scenes/rental/domain/tokens";

const VALID_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{1,63}$/;
const VALID_PLANS = new Set<ProviderPlan>(["BASIC", "STANDARD", "TEAM"]);
const DEFAULT_STAFF_HOURS = Array.from({ length: 7 }, () => ["09:00", "18:00"]);

function parseArgs(argv: string[]) {
  const args: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith("--")) {
      args[key] = true;
    } else {
      args[key] = next;
      i += 1;
    }
  }
  return {
    id: typeof args.id === "string" ? args.id.trim() : "",
    cityId: typeof args.city === "string" ? args.city.trim().toLowerCase() : "",
    name: typeof args.name === "string" ? args.name.trim() : "",
    plan: typeof args.plan === "string" ? args.plan.trim().toUpperCase() : "BASIC",
    expires: typeof args.expires === "string" ? args.expires.trim() : "",
    phone: typeof args.phone === "string" ? args.phone.trim() : undefined,
    wechatId: typeof args.wechat === "string" ? args.wechat.trim() : undefined,
    intro: typeof args.intro === "string" ? args.intro.trim() : undefined,
    staffName: typeof args.staff === "string" ? args.staff.trim() : undefined,
  };
}

function parseExpiresDate(raw: string): Date | null {
  if (!raw) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const d = new Date(`${raw}T23:59:59+08:00`);
    if (Number.isNaN(d.getTime())) throw new Error(`无效到期日期：${raw}`);
    return d;
  }
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) throw new Error(`无效到期日期：${raw}（示例：2027-12-31）`);
  return d;
}

/**
 * 新商户一键开店 CLI：
 *   npm run rental:merchant:create -- \
 *     --id provider-beihai-haiyun \
 *     --city beihai \
 *     --name "北海海韵旅居置业" \
 *     [--plan BASIC|STANDARD|TEAM] \
 *     [--expires 2027-12-31] \
 *     [--phone 13800001111] \
 *     [--wechat beihai_haiyun] \
 *     [--intro "深耕北海银滩片区"] \
 *     [--staff "张顾问"]
 */
async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.id || !opts.cityId || !opts.name) {
    console.error(
      '用法：npm run rental:merchant:create -- --id <providerId> --city <cityId> --name "<商户名>" [--plan BASIC|STANDARD|TEAM] [--expires YYYY-MM-DD] [--phone <电话>] [--wechat <微信号>] [--intro "<简介>"] [--staff "<顾问名>"]',
    );
    process.exit(1);
  }
  if (!VALID_ID_RE.test(opts.id)) {
    console.error(`❌ 商户 ID 不合法（仅允许字母/数字/-/_，2-64 位）：${opts.id}`);
    process.exit(1);
  }
  if (!VALID_PLANS.has(opts.plan as ProviderPlan)) {
    console.error(`❌ 套餐档位不合法（仅支持 BASIC / STANDARD / TEAM）：${opts.plan}`);
    process.exit(1);
  }
  const plan = opts.plan as ProviderPlan;
  const planExpiresAt = parseExpiresDate(opts.expires);

  const city = await db.city.findUnique({ where: { id: opts.cityId }, select: { id: true, name: true, active: true } });
  if (!city) {
    console.error(`❌ 城市不存在：${opts.cityId}。请先准备 data/geo/${opts.cityId}.json 并执行 npm run geo:sync -- data/geo/${opts.cityId}.json`);
    process.exit(1);
  }
  if (!city.active) {
    console.error(`❌ 城市已停用：${city.name} (${city.id})。如需启用请更新 data/geo/${city.id}.json 中 active=true 并重跑 geo:sync`);
    process.exit(1);
  }

  const existing = await db.provider.findUnique({ where: { id: opts.id }, select: { id: true, name: true } });
  if (existing) {
    console.error(`❌ 商户 ID 已存在：${existing.name} (${existing.id})。如需生成绑定链接或企微配置，请使用：npm run rental:merchant:link -- ${existing.id}`);
    process.exit(1);
  }

  const config: Prisma.InputJsonObject = {
    confirmTimeoutViewingMin: 120,
    confirmTimeoutStayMin: 720,
    ...(opts.intro ? { intro: opts.intro } : {}),
  };

  const created = await db.$transaction(async (tx) => {
    const provider = await tx.provider.create({
      data: {
        id: opts.id,
        sceneId: RENTAL_SCENE_ID,
        cityId: city.id,
        name: opts.name,
        phone: opts.phone ?? null,
        wechatId: opts.wechatId ?? null,
        status: "ACTIVE",
        plan,
        planExpiresAt,
        config,
      },
    });
    let staff: { id: string; name: string } | null = null;
    if (opts.staffName) {
      staff = await tx.viewingStaff.create({
        data: {
          providerId: provider.id,
          name: opts.staffName,
          openHours: DEFAULT_STAFF_HOURS,
          active: true,
        },
        select: { id: true, name: true },
      });
    }
    return { provider, staff };
  });

  const token = await signRentalBind(created.provider.id, "OWNER");
  const base = (process.env.APP_BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");
  const expiryText = planExpiresAt ? planExpiresAt.toISOString().slice(0, 10) : "试用/无到期日";

  console.log(`✅ 商户创建成功：${created.provider.name}（${created.provider.id}）`);
  console.log(`   城市：${city.name} (${city.id}) | 套餐：${plan} | 到期：${expiryText}`);
  if (created.staff) {
    console.log(`   默认顾问：${created.staff.name} (${created.staff.id})`);
  }
  console.log("");
  console.log("1. 店长零密码绑定链接（7 天有效，微信中打开即可登录工作台）：");
  console.log(`   ${base}/rental?mb=${encodeURIComponent(token)}\n`);
  console.log("2. 商户私域专属 H5 链接（无需再拼 &city=，服务端自动按商户城市进入）：");
  console.log(`   ${base}/rental?p=${encodeURIComponent(created.provider.id)}`);
  console.log(`   ${base}/rental/listings?p=${encodeURIComponent(created.provider.id)}\n`);
  console.log("3. 商户移动工作台：");
  console.log(`   ${base}/rental?m=list\n`);
  console.log(`💡 后续如需绑定企微群提醒或生成永久带参二维码，请运行：`);
  console.log(`   npm run rental:merchant:link -- ${created.provider.id} --wecom <url> --qr`);
}

main()
  .catch((err) => {
    console.error("❌ 创建商户失败：", err instanceof Error ? err.message : err);
    process.exit(1);
  })
  .finally(() => db.$disconnect());
