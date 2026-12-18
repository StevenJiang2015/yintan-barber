import { db } from "../db";
import { embedTexts, isLlmEnabled } from "../llm";
import { hashContent, splitMarkdown } from "./chunk";

export type KnowledgeEmbedder = (texts: readonly string[]) => Promise<number[][]>;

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
  /** 可选自定义向量生成器（主要供单测注入，缺省走 core/llm embedTexts） */
  embedder?: KnowledgeEmbedder;
};

export type IngestKnowledgeDocResult = {
  docId: string;
  skipped: boolean;
  backfilled: boolean;
  chunkCount: number;
};

/**
 * 幂等增量同步单篇共享知识文档：
 * 1. 计算 contentHash，未变化且无需补算向量时跳过（避免重复消耗 Embedding 费用）；
 * 2. 若启用了真实 Embedding（或传入 embedder）且旧切片向量为空，自动触发补算；
 * 3. Markdown 切分并批量生成向量（mock 模式自动写入空向量，检索走 Bigram 降级）；
 * 4. 单事务内原子更新 KnowledgeDoc 与全部 KnowledgeChunk。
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
    select: {
      id: true,
      contentHash: true,
      chunks: { select: { embedding: true } },
    },
  });

  const canEmbed = Boolean(input.embedder) || isLlmEnabled();
  const hasEmptyEmbedding = existing
    ? existing.chunks.some((c) => c.embedding.length === 0) ||
      (existing.chunks.length === 0 && input.content.trim().length > 0)
    : false;
  const needsEmbeddingBackfill = Boolean(existing && canEmbed && hasEmptyEmbedding);

  if (existing && !input.force && !needsEmbeddingBackfill && existing.contentHash === contentHash) {
    return { docId: existing.id, skipped: true, backfilled: false, chunkCount: existing.chunks.length };
  }

  const pieces = splitMarkdown(input.content, input.maxChunkChars ?? 300);
  const textsToEmbed = pieces.map((p) => `${input.title}${p.heading ? ` / ${p.heading}` : ""}\n${p.content}`);
  const embeddings = await (input.embedder ?? embedTexts)(textsToEmbed);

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

  return {
    docId: doc.id,
    skipped: false,
    backfilled: Boolean(existing && existing.contentHash === contentHash && needsEmbeddingBackfill && !input.force),
    chunkCount: pieces.length,
  };
}
