import "dotenv/config";
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { db } from "../src/core/db";
import { env } from "../src/core/env";
import { ossConfigured, uploadBufferToOss } from "../src/core/media";
import { monthKeySh } from "../src/core/plan";
import { DEFAULT_CITY_ID } from "../src/scenes/rental/domain/discovery";
import { extractListingDraft, sanitizeDraftPayload } from "../src/scenes/rental/domain/draft-extract";
import { providerVideoPrefix } from "../src/scenes/rental/domain/import";

const EXT_TO_MIME: Record<string, string> = {
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
};

const MAX_BYTES = 150 * 1024 * 1024;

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
    providerId: typeof args.provider === "string" ? args.provider.trim() : "",
    cityId: typeof args.city === "string" ? args.city.trim() : DEFAULT_CITY_ID,
    dir: typeof args.dir === "string" ? args.dir.trim() : "",
    concurrency: Math.max(1, Math.min(5, Number(args.concurrency ?? 2) || 2)),
    dryRun: Boolean(args["dry-run"]),
  };
}

async function runPool<T, R>(items: readonly T[], concurrency: number, worker: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  async function next() {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx], idx);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => next()));
  return results;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.providerId || !opts.dir) {
    console.error(
      "用法: npx tsx scripts/rental-video-import.ts --provider <providerId> --dir <视频目录> [--city yintan] [--concurrency 2] [--dry-run]",
    );
    process.exit(1);
  }

  const absDir = path.resolve(opts.dir);
  if (!existsSync(absDir) || !statSync(absDir).isDirectory()) {
    console.error(`目录不存在: ${absDir}`);
    process.exit(1);
  }

  const provider = await db.provider.findUnique({
    where: { id: opts.providerId },
    select: { id: true, name: true, sceneId: true },
  });
  if (!provider || provider.sceneId !== "rental") {
    console.error(`商户不存在或非房产场景: ${opts.providerId}`);
    process.exit(1);
  }

  const files = readdirSync(absDir)
    .filter((f) => EXT_TO_MIME[path.extname(f).toLowerCase()])
    .sort();

  if (!files.length) {
    console.log(`目录 ${absDir} 中未找到 .mp4 / .mov / .webm 文件。`);
    return;
  }

  const hasOss = ossConfigured("video");
  console.log(
    `商户: ${provider.name} (${provider.id}) | 城市: ${opts.cityId} | 视频数: ${files.length} | 存储模式: ${hasOss ? "OSS 直传" : "本地 Mock"} | 并发: ${opts.concurrency}`,
  );

  if (opts.dryRun) {
    for (const f of files) {
      const full = path.join(absDir, f);
      const sizeMb = (statSync(full).size / 1024 / 1024).toFixed(1);
      const txtPath = path.join(absDir, `${path.basename(f, path.extname(f))}.txt`);
      console.log(`  [dry-run] ${f} (${sizeMb}MB) ${existsSync(txtPath) ? "+ 同名 .txt 说明" : ""}`);
    }
    return;
  }

  const baseUrl = env().baseUrl;
  const rows = await runPool(files, opts.concurrency, async (filename) => {
    const full = path.join(absDir, filename);
    const stat = statSync(full);
    if (stat.size > MAX_BYTES) {
      return { file: filename, draftId: "-", status: "SKIPPED", title: "超过 150MB 上限", missing: "-", link: "-" };
    }

    const ext = path.extname(filename).toLowerCase();
    const mime = EXT_TO_MIME[ext];
    const baseName = path.basename(filename, ext);
    const txtPath = path.join(absDir, `${baseName}.txt`);
    const merchantNote = existsSync(txtPath) ? readFileSync(txtPath, "utf8").trim().slice(0, 2000) : null;

    const stamp = `${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`;
    const videoKey = `${providerVideoPrefix(provider.id)}${monthKeySh()}/${stamp}${ext}`;

    if (hasOss) {
      const buf = readFileSync(full);
      await uploadBufferToOss({ kind: "video", objectKey: videoKey, buffer: buf, contentType: mime });
    }

    const draft = await db.rentalListingDraft.create({
      data: {
        providerId: provider.id,
        createdByUserId: "cli-batch-import",
        cityId: opts.cityId,
        status: "QUEUED",
        sourceType: "cli",
        videoKey,
        merchantNote: merchantNote || `视频文件名：${baseName}`,
      },
    });

    const outcome = await extractListingDraft(draft.id);
    const latest = await db.rentalListingDraft.findUnique({ where: { id: draft.id } });
    const payload = sanitizeDraftPayload(latest?.draftPayload);
    return {
      file: filename,
      draftId: draft.id,
      status: outcome.status,
      title: payload.title ?? payload.communityMention ?? "(待补全)",
      missing: payload.missingFields.length ? payload.missingFields.join(",") : "无",
      link: `${baseUrl}/rental?m=drafts&d=${encodeURIComponent(draft.id)}`,
    };
  });

  console.table(rows);
  console.log("请将核对链接发给商户（或管理员）在手机上 10 秒确认后上架。");
}

main()
  .catch((err) => {
    console.error("[rental-video-import] 失败:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await db.$disconnect();
  });
