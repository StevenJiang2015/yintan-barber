import "dotenv/config";
import { db } from "../src/core/db";
import { ossConfigured, uploadBufferToOss } from "../src/core/media";

/**
 * 一次性存量外链图片搬迁脚本（如 Unsplash → 阿里云 OSS 相对 key）：
 * - 扫描 Community.coverPosterKey、Property.coverPosterKey、PropertyMedia(IMAGE).storageKey 与 posterKey 中以 http(s):// 开头的 URL；
 * - 下载后调用 uploadBufferToOss({ kind: "image", ... }) 上传至规范路径（shared/communities/* 或 providers/{id}/posters/*）；
 * - 将数据库字段更新为相对 OSS key（不存完整域名，后续换域名/切 CDN 仅改 IMAGE_BASE_URL）；
 * - 默认安全：未配置 OSS 时自动按 dry-run 预览；支持 --dry-run 手动预览。
 *
 * 用法：
 *   npm run images:migrate-oss -- --dry-run
 *   npm run images:migrate-oss
 */

const CONTENT_TYPE_TO_EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/heic": "heic",
};

const isExternalUrl = (v: string | null | undefined): v is string => Boolean(v && /^https?:\/\//.test(v.trim()));

function guessExt(url: string, contentType: string | null): { ext: string; mime: string } {
  const mime = (contentType ?? "").split(";")[0].trim().toLowerCase();
  if (CONTENT_TYPE_TO_EXT[mime]) {
    return { ext: CONTENT_TYPE_TO_EXT[mime], mime: mime === "image/jpg" ? "image/jpeg" : mime };
  }
  const cleanUrl = url.split("?")[0].toLowerCase();
  if (cleanUrl.endsWith(".png")) return { ext: "png", mime: "image/png" };
  if (cleanUrl.endsWith(".webp")) return { ext: "webp", mime: "image/webp" };
  if (cleanUrl.endsWith(".heic")) return { ext: "heic", mime: "image/heic" };
  return { ext: "jpg", mime: "image/jpeg" };
}

type MigrationTask = {
  label: string;
  url: string;
  keyForExt: (ext: string) => string;
  apply: (newKey: string) => Promise<void>;
};

async function main() {
  const dryRunArg = process.argv.includes("--dry-run");
  const hasImageOss = ossConfigured("image");
  const dryRun = dryRunArg || !hasImageOss;

  if (!hasImageOss && !dryRunArg) {
    console.warn("⚠️  未检测到 OSS 图片桶凭据（OSS_IMAGE_BUCKET/OSS_BUCKET + OSS_ACCESS_KEY_ID/SECRET），自动切换为 --dry-run 预览模式。");
  }

  const [communities, properties, mediaRows] = await Promise.all([
    db.community.findMany({ select: { id: true, coverPosterKey: true } }),
    db.property.findMany({ select: { id: true, providerId: true, coverPosterKey: true } }),
    db.propertyMedia.findMany({ select: { id: true, providerId: true, type: true, storageKey: true, posterKey: true } }),
  ]);

  const tasks: MigrationTask[] = [];

  for (const c of communities) {
    if (isExternalUrl(c.coverPosterKey)) {
      tasks.push({
        label: `Community:${c.id}`,
        url: c.coverPosterKey,
        keyForExt: (ext) => `shared/communities/${c.id}.${ext}`,
        apply: async (key) => {
          await db.community.update({ where: { id: c.id }, data: { coverPosterKey: key } });
        },
      });
    }
  }

  for (const p of properties) {
    if (isExternalUrl(p.coverPosterKey)) {
      tasks.push({
        label: `Property:${p.id}`,
        url: p.coverPosterKey,
        keyForExt: (ext) => `providers/${p.providerId}/posters/prop-${p.id}.${ext}`,
        apply: async (key) => {
          await db.property.update({ where: { id: p.id }, data: { coverPosterKey: key } });
        },
      });
    }
  }

  for (const m of mediaRows) {
    if (m.type === "IMAGE" && isExternalUrl(m.storageKey)) {
      tasks.push({
        label: `PropertyMedia.storageKey:${m.id}`,
        url: m.storageKey,
        keyForExt: (ext) => `providers/${m.providerId}/posters/media-img-${m.id}.${ext}`,
        apply: async (key) => {
          await db.propertyMedia.update({ where: { id: m.id }, data: { storageKey: key } });
        },
      });
    }
    if (isExternalUrl(m.posterKey)) {
      tasks.push({
        label: `PropertyMedia.posterKey:${m.id}`,
        url: m.posterKey,
        keyForExt: (ext) => `providers/${m.providerId}/posters/media-poster-${m.id}.${ext}`,
        apply: async (key) => {
          await db.propertyMedia.update({ where: { id: m.id }, data: { posterKey: key } });
        },
      });
    }
  }

  console.log(`扫描完成：共发现 ${tasks.length} 条外链图片记录（模式：${dryRun ? "DRY-RUN 预览" : "正式上传并回写 DB"}）。`);
  if (!tasks.length) return;

  if (dryRun) {
    for (const t of tasks) {
      console.log(`  [dry-run] ${t.label} -> ${t.keyForExt("jpg")}  (from ${t.url.slice(0, 72)}...)`);
    }
    return;
  }

  // 内存缓存已下载的 URL，避免多条记录引用同一张外链图时重复下载
  const downloadCache = new Map<string, { buffer: Buffer; ext: string; mime: string }>();
  let ok = 0;
  let failed = 0;

  for (const t of tasks) {
    try {
      let cached = downloadCache.get(t.url);
      if (!cached) {
        const res = await fetch(t.url, { signal: AbortSignal.timeout(20_000) });
        if (!res.ok) throw new Error(`下载失败 HTTP ${res.status}`);
        const buffer = Buffer.from(await res.arrayBuffer());
        const { ext, mime } = guessExt(t.url, res.headers.get("content-type"));
        cached = { buffer, ext, mime };
        downloadCache.set(t.url, cached);
      }

      const objectKey = t.keyForExt(cached.ext);
      await uploadBufferToOss({
        kind: "image",
        objectKey,
        buffer: cached.buffer,
        contentType: cached.mime,
      });
      await t.apply(objectKey);
      ok += 1;
      console.log(`  ✅ ${t.label} -> ${objectKey}`);
    } catch (err) {
      failed += 1;
      console.error(`  ❌ ${t.label} 失败:`, err instanceof Error ? err.message : err);
    }
  }

  console.log(`搬迁完成：成功 ${ok} 条，失败 ${failed} 条。记得在 .env 配置 IMAGE_BASE_URL 指向图片桶/CDN 域名。`);
}

main()
  .catch((err) => {
    console.error("[migrate-images-to-oss] 异常:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await db.$disconnect();
  });
