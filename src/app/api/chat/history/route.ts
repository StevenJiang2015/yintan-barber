import { NextResponse, type NextRequest } from "next/server";
import { getConversation, toChatMessage } from "@/core/conversation";
import { db } from "@/core/db";
import { handle } from "@/core/http";
import { DEFAULT_SCENE_SCOPE } from "@/core/scene";
import { getOrCreateUser } from "@/core/session";
import { withScene } from "@/scenes";

function extractScopeParams(req: NextRequest): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of req.nextUrl.searchParams.entries()) {
    if (k !== "scene" && k !== "after") out[k] = v;
  }
  return out;
}

/** 历史消息（?scene= 指定场景，支持场景作用域参数）；带 after=<消息ID> 时只返回其后的新消息 */
export const GET = handle(async (req: NextRequest) => {
  const user = await getOrCreateUser();
  const rawScope = extractScopeParams(req);
  const { sceneId, scopeKey } = withScene(req.nextUrl.searchParams.get("scene"), (scene) => ({
    sceneId: scene.id,
    scopeKey: (scene.resolveScope ? scene.resolveScope(rawScope) : DEFAULT_SCENE_SCOPE).scopeKey,
  }));
  const conv = await getConversation(user.id, sceneId, undefined, scopeKey);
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

/** 清空当前场景（及对应 scopeKey）的对话历史、草稿槽位与摘要（用于顶栏“重新开始对话”按钮） */
export const DELETE = handle(async (req: NextRequest) => {
  const user = await getOrCreateUser();
  const rawScope = extractScopeParams(req);
  const { sceneId, scopeKey } = withScene(req.nextUrl.searchParams.get("scene"), (scene) => ({
    sceneId: scene.id,
    scopeKey: (scene.resolveScope ? scene.resolveScope(rawScope) : DEFAULT_SCENE_SCOPE).scopeKey,
  }));
  const conv = await getConversation(user.id, sceneId, undefined, scopeKey);
  await db.$transaction([
    db.message.deleteMany({ where: { conversationId: conv.id } }),
    db.conversation.update({ where: { id: conv.id }, data: { slots: {}, summary: null } }),
  ]);
  return NextResponse.json({ ok: true });
});
