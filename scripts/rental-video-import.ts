import "dotenv/config";
import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { db } from "../src/core/db";
import { env } from "../src/core/env";
import { ossConfigured, uploadBufferToOss } from "../src/core/media";
import { monthKeySh } from "../src/core/plan";
import { DEFAULT_CITY_ID } from "../src/scenes/rental/domain/discovery";
import { extractListingDraft, sanitizeDraftPayload } from "../src/scenes/rental/domain/draft-extract";
import { publishListingDraft } from "../src/scenes/rental/domain/draft-publish";
import { providerPosterPrefix, providerVideoPrefix } from "../src/scenes/rental/domain/import";

const EXT_TO_MIME: Record<string, string> = {
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
};

const IMAGE_EXT_TO_MIME: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
};

const MAX_BYTES = 100 * 1024 * 1024;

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
    cityId: typeof args.city === "string" ? args.city.trim() : "",
    dir: typeof args.dir === "string" ? args.dir.trim() : "",
    concurrency: Math.max(1, Math.min(5, Number(args.concurrency ?? 2) || 2)),
    dryRun: Boolean(args["dry-run"]),
    publish: Boolean(args.publish),
    noCopy: Boolean(args["no-copy"]),
  };
}

function findCoverImage(absDir: string, baseName: string): { filePath: string; ext: string; mime: string } | null {
  for (const [ext, mime] of Object.entries(IMAGE_EXT_TO_MIME)) {
    const candidate = path.join(absDir, `${baseName}${ext}`);
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return { filePath: candidate, ext, mime };
    }
  }
  return null;
}

function copyToPublic(srcPath: string, objectKey: string): string {
  const dest = path.join(process.cwd(), "public", objectKey.replace(/^\/+/, ""));
  mkdirSync(path.dirname(dest), { recursive: true });
  copyFileSync(srcPath, dest);
  return dest;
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
      "用法: npm run rental:video-import -- --provider <providerId> --dir <视频目录> [--city yintan] [--concurrency 2] [--publish] [--no-copy] [--dry-run]",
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
    select: { id: true, name: true, sceneId: true, cityId: true },
  });
  if (!provider || provider.sceneId !== "rental") {
    console.error(`商户不存在或非房产场景: ${opts.providerId}`);
    process.exit(1);
  }
  if (provider.cityId && opts.cityId && opts.cityId !== provider.cityId) {
    console.error(`城市参数冲突：--city=${opts.cityId} 与商户所属城市（${provider.cityId}）不一致`);
    process.exit(1);
  }
  const effectiveCityId = provider.cityId || opts.cityId || DEFAULT_CITY_ID;
  opts.cityId = effectiveCityId;

  const files = readdirSync(absDir)
    .filter((f) => EXT_TO_MIME[path.extname(f).toLowerCase()])
    .sort();

  if (!files.length) {
    console.log(`目录 ${absDir} 中未找到 .mp4 / .mov / .webm 文件。`);
    return;
  }

  const e = env();
  const hasVideoOss = ossConfigured("video");
  const hasImageOss = ossConfigured("image");
  const copyLocalDemo = !hasVideoOss && e.demo && !opts.noCopy;
  const modeLabel = hasVideoOss
    ? "OSS 直传 + 云端 ASR/VLM"
    : copyLocalDemo
      ? "本地演示（自动复制到 public/）"
      : "本地 Mock（不复制文件）";

  console.log(
    `商户: ${provider.name} (${provider.id}) | 城市: ${opts.cityId} | 视频数: ${files.length} | 模式: ${modeLabel} | 自动上架: ${opts.publish ? "是（仅字段齐全时）" : "否（生成草稿待核对）"} | 并发: ${opts.concurrency}`,
  );

  if (opts.dryRun) {
    for (const f of files) {
      const full = path.join(absDir, f);
      const ext = path.extname(f).toLowerCase();
      const baseName = path.basename(f, ext);
      const sizeMb = (statSync(full).size / 1024 / 1024).toFixed(1);
      const cover = findCoverImage(absDir, baseName);
      const hasNote = existsSync(path.join(absDir, `${baseName}.txt`));
      const hasTr = existsSync(path.join(absDir, `${baseName}.transcript.txt`));
      const tags = [
        cover ? `封面(${cover.ext})` : "",
        hasNote ? ".txt说明" : "",
        hasTr ? ".transcript.txt口播" : "",
      ].filter(Boolean);
      console.log(`  [dry-run] ${f} (${sizeMb}MB)${tags.length ? ` + ${tags.join(" + ")}` : ""}`);
    }
    return;
  }

  const baseUrl = e.baseUrl;
  const rows = await runPool(files, opts.concurrency, async (filename) => {
    const full = path.join(absDir, filename);
    const stat = statSync(full);
    if (stat.size > MAX_BYTES) {
      return { file: filename, status: "SKIPPED", published: "-", poster: "-", transcript: "-", missing: "-", title: "超过 100MB 上限", link: "-" };
    }

    const ext = path.extname(filename).toLowerCase();
    const mime = EXT_TO_MIME[ext];
    const baseName = path.basename(filename, ext);
    const txtPath = path.join(absDir, `${baseName}.txt`);
    const trPath = path.join(absDir, `${baseName}.transcript.txt`);
    const merchantNote = existsSync(txtPath) ? readFileSync(txtPath, "utf8").trim().slice(0, 2000) : null;
    const localTranscript = existsSync(trPath) ? readFileSync(trPath, "utf8").trim().slice(0, 4000) : null;
    const cover = findCoverImage(absDir, baseName);

    const stamp = `${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`;
    const videoKey = `${providerVideoPrefix(provider.id)}${monthKeySh()}/${stamp}${ext}`;
    const posterKey = cover ? `${providerPosterPrefix(provider.id)}${monthKeySh()}/${stamp}${cover.ext}` : null;

    if (hasVideoOss) {
      await uploadBufferToOss({ kind: "video", objectKey: videoKey, buffer: readFileSync(full), contentType: mime });
    } else if (copyLocalDemo) {
      copyToPublic(full, videoKey);
    }

    if (cover && posterKey) {
      if (hasImageOss) {
        await uploadBufferToOss({ kind: "image", objectKey: posterKey, buffer: readFileSync(cover.filePath), contentType: cover.mime });
      } else if (e.demo && !opts.noCopy) {
        copyToPublic(cover.filePath, posterKey);
      }
    }

    const draft = await db.rentalListingDraft.create({
      data: {
        providerId: provider.id,
        createdByUserId: "cli-batch-import",
        cityId: opts.cityId,
        status: "QUEUED",
        sourceType: "cli",
        videoKey,
        posterKey,
        transcript: !hasVideoOss && localTranscript ? localTranscript : null,
        merchantNote: merchantNote || localTranscript?.slice(0, 1000) || `视频文件名：${baseName}`,
      },
    });

    const outcome = await extractListingDraft(draft.id);

    const latest = await db.rentalListingDraft.findUnique({ where: { id: draft.id } });
    const payload = sanitizeDraftPayload(latest?.draftPayload);
    const hasRealTranscript = Boolean(latest?.transcript && !latest.transcript.startsWith("（本地演示"));

    let published = "草稿";
    let finalLink = `${baseUrl}/rental?m=drafts&d=${encodeURIComponent(draft.id)}`;
    if (opts.publish && outcome.status === "READY" && payload.missingFields.length === 0) {
      try {
        const pub = await publishListingDraft({
          draftId: draft.id,
          providerId: provider.id,
          userId: "cli-batch-import",
        });
        published = pub.alreadyPublished ? "已存在" : `已上架(${pub.propertyId})`;
        finalLink = `${baseUrl}/rental?p=${encodeURIComponent(provider.id)}&city=${encodeURIComponent(opts.cityId)}`;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        published = `发布失败:${msg.slice(0, 24)}`;
      }
    } else if (opts.publish && payload.missingFields.length > 0) {
      published = "缺字段未上架";
    }

    return {
      file: filename,
      status: outcome.status === "FAILED" && latest?.errorMessage ? `FAILED(${latest.errorMessage.slice(0, 24)})` : outcome.status,
      published,
      poster: posterKey ? "有" : "默认图",
      transcript: hasRealTranscript ? `${latest!.transcript!.length}字` : "待云端ASR",
      missing: payload.missingFields.length ? payload.missingFields.join(",") : "无",
      title: payload.title ?? payload.communityMention ?? "(待补全)",
      link: finalLink,
    };
  });

  console.table(rows);
  if (!hasVideoOss) {
    console.log(
      "ℹ️  当前未配置 OSS_BUCKET：本地演示视频已同步到 public/providers/…（支持 DEMO_MODE 点播），待配好 OSS 后重跑同一命令即可直传云端并自动触发 paraformer-v2 ASR。",
    );
  }
  console.log("提示：未自动上架的草稿可直接将 link 发给商户（或管理员）在手机上 10 秒核对确认上架。");
}

main()
  .catch((err) => {
    console.error("[rental-video-import] 失败:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await db.$disconnect();
  });
