import { db } from "./db";
import type { Card, ChatMessage } from "./cards";
import type { Prisma } from "@/generated/prisma/client";

export type Slots = {
  styleId?: string;
  date?: string; // YYYY-MM-DD
  time?: string; // HH:mm
  people?: number;
  remark?: string;
  gender?: "male" | "female";
  /** 刚完成评价打分，下一句话作为评价感受 */
  reviewBookingId?: string;
};

type Db = typeof db | Prisma.TransactionClient;

export async function getConversation(userId: string, tx: Db = db) {
  const existing = await tx.conversation.findUnique({ where: { userId } });
  if (existing) return existing;
  try {
    return await tx.conversation.create({ data: { userId } });
  } catch (e) {
    // 并发首次请求时另一请求已创建（唯一约束冲突），直接读取
    if ((e as { code?: string }).code === "P2002") return tx.conversation.findUniqueOrThrow({ where: { userId } });
    throw e;
  }
}

export async function saveSlots(conversationId: string, slots: Slots, tx: Db = db) {
  await tx.conversation.update({ where: { id: conversationId }, data: { slots: slots as Prisma.InputJsonValue } });
}

export async function appendMessage(
  conversationId: string,
  m: { role: ChatMessage["role"]; content?: string | null; cards?: Card[]; suggestions?: string[] },
  tx: Db = db,
): Promise<ChatMessage> {
  const row = await tx.message.create({
    data: {
      conversationId,
      role: m.role,
      content: m.content ?? null,
      cards: m.cards?.length ? (m.cards as unknown as Prisma.InputJsonValue) : undefined,
      meta: m.suggestions?.length ? ({ suggestions: m.suggestions } as Prisma.InputJsonValue) : undefined,
    },
  });
  return toChatMessage(row);
}

/** 业务状态变化时，往用户的对话里追加一条系统通知，让对话与真实状态保持一致 */
export async function appendEventForUser(userId: string, cards: Card[], tx: Db = db) {
  const conv = await getConversation(userId, tx);
  return appendMessage(conv.id, { role: "event", cards }, tx);
}

export function toChatMessage(row: { id: string; role: string; content: string | null; cards: unknown; meta: unknown; createdAt: Date }): ChatMessage {
  const meta = (row.meta ?? {}) as { suggestions?: string[] };
  return {
    id: row.id,
    role: row.role as ChatMessage["role"],
    content: row.content,
    cards: (row.cards as Card[] | null) ?? undefined,
    suggestions: meta.suggestions,
    createdAt: row.createdAt.toISOString(),
  };
}
