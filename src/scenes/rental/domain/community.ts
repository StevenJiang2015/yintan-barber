import type { KnowledgeSourcesCardData } from "@/core/cards";
import { db } from "@/core/db";
import { formatLocationAddress } from "@/core/map";
import { searchKnowledge } from "@/core/rag";
import { RENTAL_SCENE_ID } from "../cards";

export type CommunityGuideResult = {
  found: boolean;
  text: string;
  sourcesCard?: KnowledgeSourcesCardData;
};

/**
 * 0-Token 确定性小区配套与攻略查询：
 * 1. 强绑 cityId 防跨城读取；
 * 2. 拉取同城词法 RAG 切片后，在代码层用小区名与别名精准筛选（兼容无 communityId frontmatter 的共享文档）；
 * 3. 若未命中对应小区切片，仅返回 Community + District 结构化档案，绝不混入其他小区内容。
 */
export async function buildCommunityGuide(params: {
  cityId: string;
  communityId: string;
}): Promise<CommunityGuideResult> {
  const community = await db.community.findFirst({
    where: { id: params.communityId, cityId: params.cityId },
    include: {
      city: { select: { name: true } },
      district: { select: { name: true, summary: true } },
    },
  });
  if (!community) {
    return { found: false, text: "未找到该小区的核实档案，您可以换个房源或直接告诉我您关心的配套条件。" };
  }

  const address = formatLocationAddress({
    cityName: community.city.name,
    districtName: community.district.name,
    communityName: community.name,
    address: community.address,
  });

  const needles = [community.name, ...community.aliases].map((s) => s.trim()).filter(Boolean);
  const query = `${community.name} ${community.district.name} 配套 供暖 电梯 优缺点`;
  const rag = await searchKnowledge(query, {
    sceneId: RENTAL_SCENE_ID,
    cityId: params.cityId,
    topK: 6,
    skipEmbed: true,
  }).catch(() => ({ grounded: false as const, topScore: 0, mode: "lexical" as const, hits: [] }));

  const matchedHits = rag.hits
    .map((h) => {
      const headingHit = needles.some((n) => h.heading.includes(n));
      const contentHit = needles.some((n) => h.content.includes(n));
      if (!headingHit && !contentHit) return null;
      return { hit: h, priority: headingHit ? 2 : 1 };
    })
    .filter((x): x is { hit: (typeof rag.hits)[number]; priority: number } => Boolean(x))
    .sort((a, b) => b.priority - a.priority || b.hit.score - a.hit.score)
    .slice(0, 2)
    .map((x) => x.hit);

  const facts: string[] = [
    `位于${community.district.name}（${address}）`,
    community.buildYear ? `${community.buildYear}年建成` : "",
    `距海约 ${community.beachDistanceM}m`,
    community.hasCentralHeating ? "通市政集中供暖" : "无市政集中供暖（以空调/自采暖为主）",
  ].filter(Boolean);

  const parts: string[] = [`「${community.name}」${facts.join("，")}。`];
  if (community.elevatorNote) parts.push(`楼栋与电梯：${community.elevatorNote}。`);
  if (community.tags.length) parts.push(`核心标签：${community.tags.join("、")}。`);

  const sourcesCard: KnowledgeSourcesCardData | undefined = matchedHits.length
    ? {
        type: "knowledge_sources",
        query: `${community.name} 配套与攻略`,
        sources: matchedHits.map((h) => ({
          title: h.title,
          heading: h.heading || undefined,
          excerpt: h.content,
          score: h.score,
        })),
      }
    : undefined;

  if (matchedHits.length) {
    parts.push("下方已附上核实过的小区配套与选房参考资料：");
  }

  return { found: true, text: parts.join(""), sourcesCard };
}
