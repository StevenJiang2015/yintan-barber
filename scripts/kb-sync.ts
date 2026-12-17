import "dotenv/config";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { db } from "../src/core/db";
import { embedTexts, isLlmEnabled } from "../src/core/llm";
import { ingestKnowledgeDoc } from "../src/core/rag";
import { buildPropertySearchText } from "../src/scenes/rental/domain/media";

// 零依赖知识库同步脚本：
// 1. 扫描 knowledge/<scene>/<city>/*.md，解析极简 frontmatter 并 sha256 幂等增量入库 KnowledgeDoc/Chunk；
// 2. 同步刷新 Property.descriptionEmbedding（融合房源描述 + 小区名 + 视频 caption，绝不含价格与档期）。

type Frontmatter = {
  cityId?: string;
  districtId?: string;
  communityId?: string;
  title?: string;
  category?: string;
  tags?: string[];
};

function parseFrontmatter(raw: string): { meta: Frontmatter; body: string } {
  const m = /^---\s*\n([\s\S]*?)\n---\s*\n([\s\S]*)$/.exec(raw.replace(/\r\n/g, "\n"));
  if (!m) return { meta: {}, body: raw };

  const meta: Frontmatter = {};
  for (const line of m[1].split("\n")) {
    const idx = line.indexOf(":");
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim();
    if (!val) continue;
    if (key === "tags") {
      meta.tags = val
        .split(/[,，]/)
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (key === "cityId" || key === "districtId" || key === "communityId" || key === "title" || key === "category") {
      meta[key] = val;
    }
  }
  return { meta, body: m[2].trim() };
}

function walkMarkdownFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...walkMarkdownFiles(full));
    else if (entry.endsWith(".md")) out.push(full);
  }
  return out.sort();
}

async function syncKnowledgeDocs() {
  const root = path.resolve(process.cwd(), "knowledge");
  const files = walkMarkdownFiles(root);
  let synced = 0;
  let skipped = 0;
  let chunks = 0;

  for (const file of files) {
    const rel = path.relative(root, file).replace(/\\/g, "/");
    const [sceneId, cityDir] = rel.split("/");
    const slug = rel.replace(/\.md$/, "");
    const raw = readFileSync(file, "utf8");
    const { meta, body } = parseFrontmatter(raw);

    const res = await ingestKnowledgeDoc({
      sceneId,
      slug,
      title: meta.title || path.basename(file, ".md"),
      cityId: meta.cityId ?? cityDir ?? null,
      districtId: meta.districtId ?? null,
      communityId: meta.communityId ?? null,
      category: meta.category ?? "guide",
      tags: meta.tags ?? [],
      content: body,
    });
    if (res.skipped) skipped++;
    else synced++;
    chunks += res.chunkCount;
  }

  console.log(`📚 知识库同步完成：更新 ${synced} 篇、跳过未变 ${skipped} 篇、总切片 ${chunks} 条（LLM=${isLlmEnabled() ? "dashscope" : "mock-lexical"}）`);
}

async function syncPropertyEmbeddings() {
  if (!isLlmEnabled()) {
    console.log("ℹ️  当前为 mock 模式，跳过 Property.descriptionEmbedding 在线向量化（检索自动使用 Bigram 重排）");
    return;
  }
  const props = await db.property.findMany({
    where: { active: true },
    include: {
      community: { select: { name: true, aliases: true, hasCentralHeating: true, tags: true } },
      district: { select: { name: true } },
      media: { where: { moderationStatus: "APPROVED" }, select: { caption: true, aiSummary: true } },
    },
  });
  if (!props.length) return;
  const texts = props.map(buildPropertySearchText);
  const vectors = await embedTexts(texts);
  for (let i = 0; i < props.length; i++) {
    await db.property.update({
      where: { id: props[i].id },
      data: { descriptionEmbedding: vectors[i] ?? [] },
    });
  }
  console.log(`🏠 已刷新 ${props.length} 套房源的纯语义向量（融合视频 caption，不含价格与档期）`);
}

async function main() {
  await syncKnowledgeDocs();
  await syncPropertyEmbeddings();
}

const isDirectRun = process.argv[1]?.endsWith("kb-sync.ts");
if (isDirectRun) {
  main()
    .catch((e) => {
      console.error(e);
      process.exit(1);
    })
    .finally(() => db.$disconnect());
}
