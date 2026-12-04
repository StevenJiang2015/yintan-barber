import { db } from "./db";
import type { ChatMessage } from "./cards";
import type { Prisma } from "@/generated/prisma/client";

// 对话按 (用户, 场景) 隔离：同一用户在不同场景中的草稿槽位与消息互不覆盖。

type Db = typeof db | Prisma.TransactionClient;

export async function getConversation(userId: string, sceneId: string, tx: Db = db) {
  const where = { userId_sceneId: { userId, sceneId } };
  const existing = await tx.conversation.findUnique({ where });
  if (existing) return existing;
  try {
    return await tx.conversation.create({ data: { userId, sceneId } });
  } catch (e) {
    // 并发首次请求时另一请求已创建（唯一约束冲突），直接读取
    if ((e as { code?: string }).code === "P2002") return tx.conversation.findUniqueOrThrow({ where });
    throw e;
  }
}

export async function saveSlots<TSlots extends Record<string, unknown>>(conversationId: string, slots: TSlots, tx: Db = db) {
  await tx.conversation.update({ where: { id: conversationId }, data: { slots: slots as Prisma.InputJsonValue } });
}

export async function appendMessage<TCard>(
  conversationId: string,
  m: { role: ChatMessage["role"]; content?: string | null; cards?: TCard[]; suggestions?: string[] },
  tx: Db = db,
): Promise<ChatMessage<TCard>> {
  const row = await tx.message.create({
    data: {
      conversationId,
      role: m.role,
      content: m.content ?? null,
      cards: m.cards?.length ? (m.cards as unknown as Prisma.InputJsonValue) : undefined,
      meta: m.suggestions?.length ? ({ suggestions: m.suggestions } as Prisma.InputJsonValue) : undefined,
    },
  });
  return toChatMessage<TCard>(row);
}

/** 业务状态变化时，往用户在该场景的对话里追加一条系统事件，让对话与真实状态保持一致 */
export async function appendEventForUser<TCard>(userId: string, sceneId: string, cards: TCard[], tx: Db = db) {
  const conv = await getConversation(userId, sceneId, tx);
  return appendMessage<TCard>(conv.id, { role: "event", cards }, tx);
}

export function toChatMessage<TCard>(row: { id: string; role: string; content: string | null; cards: unknown; meta: unknown; createdAt: Date }): ChatMessage<TCard> {
  const meta = (row.meta ?? {}) as { suggestions?: string[] };
  return {
    id: row.id,
    role: row.role as ChatMessage["role"],
    content: row.content,
    cards: (row.cards as TCard[] | null) ?? undefined,
    suggestions: meta.suggestions,
    createdAt: row.createdAt.toISOString(),
  };
}
