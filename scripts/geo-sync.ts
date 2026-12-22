import "dotenv/config";
import { db } from "../src/core/db";
import { syncGeoDir, syncGeoFile } from "../src/scenes/rental/domain/geo-sync";

/**
 * 多城市地理主数据（City / District / Community）幂等同步工具：
 *   npm run geo:sync                          # 同步 data/geo/*.json 全部城市
 *   npm run geo:sync -- data/geo/beihai.json  # 仅同步指定城市文件
 *   npm run geo:sync -- --dry-run             # 仅校验结构与跨城冲突，不写入数据库
 */
async function main() {
  const args = process.argv.slice(2);
  let dryRun = false;
  const targets: string[] = [];

  for (const a of args) {
    if (a === "--dry-run") {
      dryRun = true;
    } else if (a.startsWith("-")) {
      console.error(`❌ 未知参数：${a}`);
      console.error("用法：npm run geo:sync [-- <json文件路径> ...] [--dry-run]");
      process.exit(1);
    } else {
      targets.push(a);
    }
  }

  const results = [];
  if (targets.length > 0) {
    for (const f of targets) {
      results.push(await syncGeoFile(f, { dryRun }));
    }
  } else {
    results.push(...(await syncGeoDir("data/geo", { dryRun })));
  }

  if (results.length === 0) {
    console.log("ℹ️  未找到任何 data/geo/*.json 文件。");
    return;
  }

  const prefix = dryRun ? "🧪 [dry-run] 地理主数据校验通过" : "✅ 地理主数据同步完成";
  console.log(`${prefix}（共 ${results.length} 个城市）：`);
  for (const r of results) {
    console.log(
      `   - ${r.cityName} (${r.cityId}, active=${r.active})：片区 ${r.districtsUpserted} 个、小区 ${r.communitiesUpserted} 个`,
    );
  }
}

main()
  .catch((err) => {
    console.error("❌ 地理主数据同步失败：", err instanceof Error ? err.message : err);
    process.exit(1);
  })
  .finally(() => db.$disconnect());
