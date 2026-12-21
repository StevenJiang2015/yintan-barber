import { db } from "../db";
import { embedQuery } from "../llm";
import { chineseBigrams } from "./chunk";

export type RagFilter = {
  sceneId: string;
  cityId?: string;
  districtId?: string;
  communityId?: string;
  category?: string;
};

export type IndexedChunk = {
  id: string;
  docId: string;
  docTitle: string;
  docSlug: string;
  cityId: string | null;
  districtId: string | null;
  communityId: string | null;
  heading: string;
  content: string;
  tags: string[];
  embedding: number[];
};

export type RagHit = {
  id: string;
  docId: string;
  title: string;
  slug: string;
  heading: string;
  content: string;
  cityId: string | null;
  districtId: string | null;
  communityId: string | null;
  score: number;
  vectorScore: number;
  lexicalScore: number;
};

export type RagSearchResult = {
  grounded: boolean;
  topScore: number;
  mode: "hybrid" | "lexical";
  hits: RagHit[];
};

/** 底层切片召回器抽象：Phase 0–2 使用 PG Float[] 扫描，Phase 3 切 pgvector 仅替换此实现 */
export interface ChunkRetriever {
  fetchCandidates(filter: RagFilter): Promise<IndexedChunk[]>;
}

/** 默认 PG Float[] 召回器（先按 Metadata 强过滤，避免跨场景/跨城市污染） */
export const pgFloatChunkRetriever: ChunkRetriever = {
  async fetchCandidates(filter) {
    const rows = await db.knowledgeChunk.findMany({
      where: {
        sceneId: filter.sceneId,
        ...(filter.cityId ? { cityId: filter.cityId } : {}),
        ...(filter.districtId ? { districtId: filter.districtId } : {}),
        ...(filter.communityId ? { communityId: filter.communityId } : {}),
        ...(filter.category ? { doc: { category: filter.category } } : {}),
      },
      include: {
        doc: { select: { title: true, slug: true } },
      },
    });
    return rows.map((r) => ({
      id: r.id,
      docId: r.docId,
      docTitle: r.doc.title,
      docSlug: r.doc.slug,
      cityId: r.cityId,
      districtId: r.districtId,
      communityId: r.communityId,
      heading: r.heading,
      content: r.content,
      tags: r.tags,
      embedding: r.embedding,
    }));
  },
};

/** 计算两向量的余弦相似度，归一化到 [0, 1] */
export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (!a.length || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  const raw = dot / (Math.sqrt(normA) * Math.sqrt(normB));
  return Math.max(0, Math.min(1, raw));
}

/** 基于中文二元 Bigram 覆盖率的轻量词法匹配分（支持可选高频背景词降权，切片标题/标签权重略高、仅命中文档总标题降权），归入 [0, 1] */
export function lexicalScore(
  queryBigrams: readonly string[],
  chunk: Pick<IndexedChunk, "docTitle" | "heading" | "content" | "tags">,
  idfMap?: ReadonlyMap<string, number>,
): number {
  if (!queryBigrams.length) return 0;
  const sectionText = `${chunk.heading} ${chunk.tags.join(" ")}`.toLowerCase();
  const bodyText = chunk.content.toLowerCase();
  const docTitleText = chunk.docTitle.toLowerCase();

  let matchedWeight = 0;
  let totalWeight = 0;
  for (const gram of queryBigrams) {
    const idf = idfMap?.get(gram) ?? 1;
    totalWeight += idf;
    if (sectionText.includes(gram)) {
      matchedWeight += 1.25 * idf;
    } else if (bodyText.includes(gram)) {
      matchedWeight += 1.0 * idf;
    } else if (docTitleText.includes(gram)) {
      matchedWeight += 0.5 * idf;
    }
  }
  if (totalWeight <= 0) return 0;
  return Math.min(1, matchedWeight / totalWeight);
}

const RRF_K = 40;
const VECTOR_WEIGHT = 0.65;
const LEXICAL_WEIGHT = 0.35;

/**
 * 纯函数混合排序器：
 * - 有向量时：余弦(0.65) + Bigram(0.35) RRF 融合排序，置信度分采用加权归一化分供 V4a 门控；
 * - 无向量（mock / 未配置 Key）时：纯词法降级（对跨文档高频背景词降权），抑制“城市名”等通用词误触发，保证零外部依赖可测可用。
 */
export function rankChunks(params: {
  query: string;
  queryEmbedding?: readonly number[];
  candidates: readonly IndexedChunk[];
  topK?: number;
  minScore?: number;
}): RagSearchResult {
  const topK = params.topK ?? 4;
  const minScore = params.minScore ?? 0.22;
  if (!params.candidates.length || !params.query.trim()) {
    return { grounded: false, topScore: 0, mode: "lexical", hits: [] };
  }

  const qBigrams = chineseBigrams(params.query);
  const qVec = params.queryEmbedding ?? [];
  const useVector = qVec.length > 0 && params.candidates.some((c) => c.embedding.length === qVec.length);

  // 当候选切片数 >= 4 时，对跨文档高频背景词（出现在 >= 40% 切片中，如城市名/通用词）做降权，防止误触发 V4a 门控
  let idfMap: Map<string, number> | undefined;
  if (params.candidates.length >= 4 && qBigrams.length > 0) {
    const n = params.candidates.length;
    const haystack = params.candidates.map((c) => `${c.docTitle} ${c.heading} ${c.tags.join(" ")} ${c.content}`.toLowerCase());
    idfMap = new Map();
    for (const gram of qBigrams) {
      let df = 0;
      for (const text of haystack) {
        if (text.includes(gram)) df += 1;
      }
      idfMap.set(gram, df / n >= 0.4 ? 0.2 : 1.0);
    }
  }

  const scored = params.candidates.map((chunk) => {
    const vScore = useVector ? cosineSimilarity(qVec, chunk.embedding) : 0;
    const lScore = lexicalScore(qBigrams, chunk, idfMap);
    return { chunk, vScore, lScore, rrf: 0, finalScore: 0 };
  });

  if (useVector) {
    const byVec = [...scored].sort((a, b) => b.vScore - a.vScore);
    const byLex = [...scored].sort((a, b) => b.lScore - a.lScore);
    byVec.forEach((item, idx) => {
      item.rrf += VECTOR_WEIGHT / (RRF_K + idx + 1);
    });
    byLex.forEach((item, idx) => {
      item.rrf += LEXICAL_WEIGHT / (RRF_K + idx + 1);
    });
    for (const item of scored) {
      // 保留 [0, 1] 可解释置信度供 minScore 门控，排序以 RRF 融合为主
      item.finalScore = VECTOR_WEIGHT * item.vScore + LEXICAL_WEIGHT * item.lScore;
    }
    scored.sort((a, b) => b.rrf - a.rrf || b.finalScore - a.finalScore);
  } else {
    for (const item of scored) {
      item.finalScore = item.lScore;
    }
    scored.sort((a, b) => b.finalScore - a.finalScore);
  }

  const hits: RagHit[] = scored
    .filter((s) => s.finalScore > 0)
    .slice(0, topK)
    .map((s) => ({
      id: s.chunk.id,
      docId: s.chunk.docId,
      title: s.chunk.docTitle,
      slug: s.chunk.docSlug,
      heading: s.chunk.heading,
      content: s.chunk.content,
      cityId: s.chunk.cityId,
      districtId: s.chunk.districtId,
      communityId: s.chunk.communityId,
      score: Number(s.finalScore.toFixed(4)),
      vectorScore: Number(s.vScore.toFixed(4)),
      lexicalScore: Number(s.lScore.toFixed(4)),
    }));

  const topScore = hits[0]?.score ?? 0;
  return {
    grounded: hits.length > 0 && topScore >= minScore,
    topScore,
    mode: useVector ? "hybrid" : "lexical",
    hits: hits.filter((h) => h.score >= minScore * 0.6),
  };
}

export type RagSearchOptions = RagFilter & {
  topK?: number;
  minScore?: number;
  retriever?: ChunkRetriever;
  /** 跳过付费 Embedding 调用，直接走纯 Bigram 词法检索（用于降级、mock 与超配额路径） */
  skipEmbed?: boolean;
};

/** 通用共享知识检索入口（Metadata 强过滤 + 混合 RRF + V4a 依据门控） */
export async function searchKnowledge(query: string, opts: RagSearchOptions): Promise<RagSearchResult> {
  const retriever = opts.retriever ?? pgFloatChunkRetriever;
  const [candidates, queryEmbedding] = await Promise.all([
    retriever.fetchCandidates({
      sceneId: opts.sceneId,
      cityId: opts.cityId,
      districtId: opts.districtId,
      communityId: opts.communityId,
      category: opts.category,
    }),
    opts.skipEmbed ? Promise.resolve([] as number[]) : embedQuery(query).catch(() => [] as number[]),
  ]);

  return rankChunks({
    query,
    queryEmbedding,
    candidates,
    topK: opts.topK,
    minScore: opts.minScore,
  });
}
