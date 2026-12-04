import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/lib/db";
import { handle } from "@/lib/http";
import { getOrCreateUser } from "@/lib/session";
import { getConversation, toChatMessage } from "@/lib/conversation";

/** 历史消息；带 after=<消息ID> 时只返回其后的新消息（前端轮询以获取店家确认等系统通知） */
export const GET = handle(async (req: NextRequest) => {
  const user = await getOrCreateUser();
  const conv = await getConversation(user.id);
  const afterId = req.nextUrl.searchParams.get("after");
  const after = afterId ? await db.message.findFirst({ where: { id: afterId, conversationId: conv.id } }) : null;
  const rows = await db.message.findMany({
    where: { conversationId: conv.id, ...(after ? { createdAt: { gt: after.createdAt } } : {}) },
    orderBy: { createdAt: after ? "asc" : "desc" },
    take: 50,
  });
  const list = after ? rows : rows.reverse();
  return NextResponse.json({ messages: list.map(toChatMessage) });
});
