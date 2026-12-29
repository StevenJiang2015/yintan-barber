// 核心卡片协议（前后端共享，严禁引入服务端模块，也不得引入任何场景）。
// 核心只定义跨场景通用卡片与泛型消息/流事件；场景卡片在 src/scenes/<scene>/cards.ts 中定义，
// 前端通过 src/scenes/ui.ts 的渲染器注册表按 type 分发。

/** 跨场景通用卡片：系统状态通知 */
export type NoticeCardData = {
  type: "notice";
  level: "info" | "success" | "warn";
  text: string;
  /** 关联的业务实体 ID（如预约、订单），仅供追踪 */
  refId?: string;
  replies?: string[];
};

/** 跨场景通用卡片：RAG 知识检索来源溯源（折叠展示，防幻觉可验证） */
export type KnowledgeSourcesCardData = {
  type: "knowledge_sources";
  query?: string;
  sources: {
    title: string;
    heading?: string;
    excerpt: string;
    score?: number;
  }[];
};

/** 跨场景通用卡片联合 */
export type CommonCard = NoticeCardData | KnowledgeSourcesCardData;

/** 所有卡片的最小结构：以 type 区分，前端未知类型静默忽略 */
export type CardBase = { type: string };

export function isCommonCard(card: CardBase): card is CommonCard {
  return card.type === "notice" || card.type === "knowledge_sources";
}

/** 合并同条消息内的多张 knowledge_sources 卡片并按 (title, heading) 去重切片，保留首次出现位置 */
export function mergeKnowledgeSourcesCards<T extends CardBase>(cards: readonly T[]): T[] {
  const out: T[] = [];
  let firstKsIndex = -1;
  let mergedSources: KnowledgeSourcesCardData["sources"] = [];
  const seen = new Set<string>();

  for (const card of cards) {
    if (card.type !== "knowledge_sources") {
      out.push(card);
      continue;
    }
    const ks = card as unknown as KnowledgeSourcesCardData;
    const deduped = (ks.sources ?? []).filter((s) => {
      const key = `${s.title}\0${s.heading ?? ""}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    if (firstKsIndex === -1) {
      firstKsIndex = out.length;
      mergedSources = [...deduped];
      out.push({ ...ks, sources: mergedSources } as unknown as T);
    } else {
      mergedSources.push(...deduped);
    }
  }

  return out;
}

export function formatCommonCardNote(card: CommonCard): string {
  if (card.type === "notice") return `[系统通知：${card.text}]`;
  const titles = [...new Set(card.sources.map((s) => s.title))].slice(0, 3).join("、");
  return `[引用知识：${titles || "共" + card.sources.length + "条"}]`;
}

export type ChatMessage<TCard = CommonCard> = {
  id: string;
  role: "user" | "assistant" | "event";
  content?: string | null;
  cards?: TCard[];
  suggestions?: string[];
  createdAt: string;
};

/** /api/chat 返回的 NDJSON 流事件，每行一条（v2 新增 status 进度与 reset 洁净降级） */
export type StreamEvent<TCard = CommonCard> =
  | { t: "status"; d: string }
  | { t: "reset" }
  | { t: "text"; d: string }
  | { t: "card"; d: TCard }
  | { t: "suggest"; d: string[] }
  | { t: "error"; d: string }
  | { t: "done"; id: string };
