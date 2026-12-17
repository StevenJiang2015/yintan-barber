import { db } from "../db";
import { embedTexts } from "../llm";
import { hashContent, splitMarkdown } from "./chunk";

export type IngestKnowledgeDocInput = {
  sceneId: string;
  slug: string;
  title: string;
  content: string;
  cityId?: string | null;
  districtId?: string | null;
  communityId?: string | null;
  category?: string;
  tags?: string[];
  maxChunkChars?: number;
  force?: boolean;
};

export type IngestKnowledgeDocResult = {
  docId: string;
  skipped: boolean;
  chunkCount: number;
};

/**
 * 幂等增量同步单篇共享知识文档：
 * 1. 计算 contentHash，未变化则跳过（避免重复消耗 Embedding 费用）；
 * 2. Markdown 切分并批量生成向量（mock 模式自动写入空向量，检索走 Bigram 降级）；
 * 3. 单事务内原子更新 KnowledgeDoc 与全部 KnowledgeChunk。
 */
export async function ingestKnowledgeDoc(input: IngestKnowledgeDocInput): Promise<IngestKnowledgeDocResult> {
  const contentHash = hashContent(
    JSON.stringify({
      title: input.title,
      cityId: input.cityId ?? null,
      districtId: input.districtId ?? null,
      communityId: input.communityId ?? null,
      category: input.category ?? "guide",
      tags: input.tags ?? [],
      content: input.content.trim(),
    }),
  );

  const existing = await db.knowledgeDoc.findUnique({
    where: { sceneId_slug: { sceneId: input.sceneId, slug: input.slug } },
    select: { id: true, contentHash: true, _count: { select: { chunks: true } } },
  });

  if (existing && !input.force && existing.contentHash === contentHash) {
    return { docId: existing.id, skipped: true, chunkCount: existing._count.chunks };
  }

  const pieces = splitMarkdown(input.content, input.maxChunkChars ?? 300);
  const textsToEmbed = pieces.map((p) => `${input.title}${p.heading ? ` / ${p.heading}` : ""}\n${p.content}`);
  const embeddings = await embedTexts(textsToEmbed);

  const doc = await db.$transaction(async (tx) => {
    const saved = await tx.knowledgeDoc.upsert({
      where: { sceneId_slug: { sceneId: input.sceneId, slug: input.slug } },
      create: {
        sceneId: input.sceneId,
        slug: input.slug,
        title: input.title,
        cityId: input.cityId ?? null,
        districtId: input.districtId ?? null,
        communityId: input.communityId ?? null,
        category: input.category ?? "guide",
        tags: input.tags ?? [],
        contentHash,
      },
      update: {
        title: input.title,
        cityId: input.cityId ?? null,
        districtId: input.districtId ?? null,
        communityId: input.communityId ?? null,
        category: input.category ?? "guide",
        tags: input.tags ?? [],
        contentHash,
      },
    });

    await tx.knowledgeChunk.deleteMany({ where: { docId: saved.id } });
    if (pieces.length) {
      await tx.knowledgeChunk.createMany({
        data: pieces.map((p, idx) => ({
          docId: saved.id,
          sceneId: input.sceneId,
          cityId: input.cityId ?? null,
          districtId: input.districtId ?? null,
          communityId: input.communityId ?? null,
          heading: p.heading,
          content: p.content,
          tags: input.tags ?? [],
          embedding: embeddings[idx] ?? [],
          chunkIndex: p.chunkIndex,
        })),
      });
    }
    return saved;
  });

  return { docId: doc.id, skipped: false, chunkCount: pieces.length };
}
