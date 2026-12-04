// 核心卡片协议（前后端共享，严禁引入服务端模块，也不得引入任何场景）。
// 核心只定义跨场景通用卡片与泛型消息/流事件；场景卡片在 src/scenes/<scene>/cards.ts 中定义，
// 前端通过 src/scenes/ui.ts 的渲染器注册表按 type 分发。

/** 跨场景通用卡片：系统状态通知 */
export type CommonCard = {
  type: "notice";
  level: "info" | "success" | "warn";
  text: string;
  /** 关联的业务实体 ID（如预约、订单），仅供追踪 */
  refId?: string;
  replies?: string[];
};

/** 所有卡片的最小结构：以 type 区分，前端未知类型静默忽略 */
export type CardBase = { type: string };

export function isCommonCard(card: CardBase): card is CommonCard {
  return card.type === "notice";
}

export function formatCommonCardNote(card: CommonCard): string {
  return `[系统通知：${card.text}]`;
}

export type ChatMessage<TCard = CommonCard> = {
  id: string;
  role: "user" | "assistant" | "event";
  content?: string | null;
  cards?: TCard[];
  suggestions?: string[];
  createdAt: string;
};

/** /api/chat 返回的 NDJSON 流事件，每行一条 */
export type StreamEvent<TCard = CommonCard> =
  | { t: "text"; d: string }
  | { t: "card"; d: TCard }
  | { t: "suggest"; d: string[] }
  | { t: "error"; d: string }
  | { t: "done"; id: string };
