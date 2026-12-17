import "dotenv/config";
import { readFileSync } from "node:fs";
import path from "node:path";
import { db } from "../src/core/db";
import { importRentalBundle } from "../src/scenes/rental/domain/import";

/**
 * 批量导入 / 幂等更新房产房源、物理套间与实拍媒体（自动同步 hasVideo 并重算纯语义向量）：
 *   npm run rental:import -- data/rental-import.example.json
 */
async function main() {
  const inputArg = process.argv[2];
  if (!inputArg) {
    console.error("用法：npm run rental:import -- <json文件路径>");
    console.error("示例：npm run rental:import -- data/rental-import.example.json");
    process.exit(1);
  }

  const filePath = path.resolve(process.cwd(), inputArg);
  const rawText = readFileSync(filePath, "utf8");
  const parsedJson = JSON.parse(rawText);

  const result = await importRentalBundle(parsedJson);
  console.log("✅ 房源与媒体导入完成：");
  console.log(`   - 房源 upsert：${result.imported} 套（${result.propertyIds.join(", ")}）`);
  console.log(`   - 套间 upsert：${result.unitsUpserted} 间`);
  console.log(`   - 媒体 upsert：${result.mediaUpserted} 条（已自动同步 hasVideo / primaryVideoDurationSec）`);
  console.log(
    `   - 语义向量：已更新 ${result.embeddingsUpdated} 套，跳过 ${result.embeddingsSkipped} 套`,
  );
}

main()
  .catch((e) => {
    console.error("❌ 导入失败：", e instanceof Error ? e.message : e);
    process.exit(1);
  })
  .finally(() => db.$disconnect());
