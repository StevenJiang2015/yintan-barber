import "dotenv/config";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { db } from "../src/core/db";
import { headOssObject, ossConfigured, uploadBufferToOss } from "../src/core/media";

/**
 * 一次性存量本地视频同步脚本（public/providers/.../videos/... → 阿里云 OSS 私有前缀，零改库）：
 * - 扫描数据库中 PropertyMedia(type=VIDEO) 的相对 storageKey 以及 public/providers/{providerId}/videos/ 下的本地视频；
 * - 若对应本地文件存在，则通过 V1 签名 HEAD 检查 OSS 是否已存在同大小对象（幂等跳过，支持 --force 强制覆盖）；
 * - 使用 uploadBufferToOss({ kind: "video", ... }) 直传至完全相同的 objectKey；
 * - 安全默认：未配置 OSS 凭据时自动按 --dry-run 预览模式运行；支持 --dry-run / --force。
 *
 * 用法：
 *   npm run videos:sync-oss -- --dry-run
 *   npm run videos:sync-oss
 *   npm run videos:sync-oss -- --force
 */

const EXT_TO_MIME: Record<string, string> = {
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
};

function walkVideoFiles(dir: string, rootDir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkVideoFiles(full, rootDir, out);
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (EXT_TO_MIME[ext]) {
        const rel = path.relative(rootDir, full).split(path.sep).join("/");
        if (rel.includes("/videos/")) out.push(rel);
      }
    }
  }
  return out;
}

function safeResolvePublicFile(publicDir: string, key: string): string | null {
  const clean = key.replace(/^\/+/, "");
  if (!clean || clean.includes("..") || !/^[\w\-./]+$/.test(clean)) return null;
  const full = path.join(publicDir, clean);
  if (!full.startsWith(publicDir + path.sep) || !existsSync(full) || !statSync(full).isFile()) return null;
  return full;
}

async function main() {
  const dryRunArg = process.argv.includes("--dry-run");
  const force = process.argv.includes("--force");
  const hasVideoOss = ossConfigured("video");
  const dryRun = dryRunArg || !hasVideoOss;

  if (!hasVideoOss && !dryRunArg) {
    console.warn("⚠️  未检测到 OSS 视频桶凭据（OSS_BUCKET + OSS_ACCESS_KEY_ID/SECRET），自动切换为 --dry-run 预览模式。");
  }

  const publicDir = path.join(process.cwd(), "public");
  const mediaRows = await db.propertyMedia.findMany({
    where: { type: "VIDEO" },
    select: { id: true, providerId: true, storageKey: true },
  });

  const dbKeySet = new Set<string>();
  const keyMap = new Map<string, { objectKey: string; localPath: string; sizeBytes: number; mime: string; source: string }>();

  const register = (rawKey: string, source: string) => {
    const clean = rawKey.trim().replace(/^\/+/, "");
    if (/^https?:\/\//.test(clean)) return;
    if (source === "DB") dbKeySet.add(clean);
    const localPath = safeResolvePublicFile(publicDir, clean);
    if (!localPath) return;
    const ext = path.extname(localPath).toLowerCase();
    const mime = EXT_TO_MIME[ext];
    if (!mime) return;
    const existing = keyMap.get(clean);
    if (existing) {
      if (!existing.source.includes(source)) existing.source += `+${source}`;
      return;
    }
    keyMap.set(clean, {
      objectKey: clean,
      localPath,
      sizeBytes: statSync(localPath).size,
      mime,
      source,
    });
  };

  for (const row of mediaRows) {
    register(row.storageKey, "DB");
  }
  for (const rel of walkVideoFiles(path.join(publicDir, "providers"), publicDir)) {
    register(rel, "public");
  }

  const missingInLocal = [...dbKeySet].filter((k) => !keyMap.has(k));
  const tasks = [...keyMap.values()].sort((a, b) => a.objectKey.localeCompare(b.objectKey));

  console.log(
    `扫描完成：DB 视频记录 ${mediaRows.length} 条，匹配本地文件 ${tasks.length} 个（模式：${dryRun ? "DRY-RUN 预览" : force ? "强制覆盖上传" : "增量幂等上传"}）。`,
  );
  if (missingInLocal.length) {
    console.warn(`⚠️  以下 ${missingInLocal.length} 条 DB 视频在 public/ 下未找到本地文件（请确认是否已在云端）：`);
    for (const k of missingInLocal) console.warn(`  - ${k}`);
  }
  if (!tasks.length) return;

  if (dryRun) {
    for (const t of tasks) {
      const mb = (t.sizeBytes / 1024 / 1024).toFixed(2);
      console.log(`  [dry-run] ${t.objectKey} (${mb} MB, ${t.mime}, 来源: ${t.source})`);
    }
    return;
  }

  let uploaded = 0;
  let skipped = 0;
  let failed = 0;

  for (const t of tasks) {
    const mb = (t.sizeBytes / 1024 / 1024).toFixed(2);
    try {
      if (!force) {
        const head = await headOssObject({ kind: "video", objectKey: t.objectKey });
        if (head.exists && head.contentLength === t.sizeBytes) {
          skipped += 1;
          console.log(`  ⏭️  已存在且大小一致，跳过: ${t.objectKey} (${mb} MB)`);
          continue;
        }
      }
      await uploadBufferToOss({
        kind: "video",
        objectKey: t.objectKey,
        buffer: readFileSync(t.localPath),
        contentType: t.mime,
      });
      uploaded += 1;
      console.log(`  ✅ 已上传: ${t.objectKey} (${mb} MB)`);
    } catch (err) {
      failed += 1;
      console.error(`  ❌ 失败 ${t.objectKey}:`, err instanceof Error ? err.message : err);
    }
  }

  console.log(`同步完成：上传 ${uploaded} 个，跳过 ${skipped} 个，失败 ${failed} 个。`);
}

main()
  .catch((err) => {
    console.error("[sync-videos-to-oss] 异常:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await db.$disconnect();
  });
