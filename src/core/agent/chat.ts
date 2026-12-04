import { z } from "zod";
import type { User } from "@/generated/prisma/client";
import { moderateText } from "../adapters/moderation";
import type { StreamEvent } from "../cards";
import { appendMessage, getConversation, saveSlots } from "../conversation";
import { fail, rateLimit } from "../http";
import type { Scene } from "../scene";
import { runSceneAction, runSceneText } from "./runner";

// 与场景无关的对话管线：限流 → 内容安全 → 动作校验 → 用户消息入库 → 运行场景 → 流式输出 → 槽位与回复入库。

export const chatEnvelopeSchema = z.object({
  scene: z.string().optional(),
  text: z.string().trim().min(1).max(300).optional(),
  action: z.unknown().optional(),
});
export type ChatEnvelope = z.infer<typeof chatEnvelopeSchema>;

export async function handleChatTurn<Ctx extends { slots: TSlots }, TSlots extends Record<string, unknown>, TAction, TCard>(
  scene: Scene<Ctx, TSlots, TAction, TCard>,
  user: User,
  input: ChatEnvelope,
): Promise<Response> {
  if (!input.text && input.action === undefined) throw fail(400, "bad_request", "消息不能为空");
  rateLimit(`chat:${user.id}`, 20, 60000);

  let action: TAction | undefined;
  if (input.action !== undefined) {
    const parsed = scene.actionSchema.safeParse(input.action);
    if (!parsed.success) throw fail(400, "bad_action", "不支持的操作");
    action = parsed.data;
  }
  if (input.text) {
    const mod = await moderateText(input.text);
    if (!mod.ok) throw fail(400, "content_rejected", "这条消息暂时无法处理，换个说法试试");
  }

  const conv = await getConversation(user.id, scene.id);
  const slots = (conv.slots ?? {}) as TSlots;

  // 先保存用户侧消息（卡片点击也由场景转成“可见的精简气泡”，保证对话记录完整）
  if (action !== undefined) {
    await appendMessage(conv.id, { role: "user", ...(await scene.userMessageForAction(action)) });
  } else {
    await appendMessage(conv.id, { role: "user", content: input.text });
  }

  const ctx = await scene.loadContext(user, slots);
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const emit = (e: StreamEvent<TCard>) => controller.enqueue(encoder.encode(`${JSON.stringify(e)}\n`));
      try {
        const turn =
          action !== undefined
            ? await runSceneAction(scene, ctx, action, emit)
            : await runSceneText(scene, ctx, conv.id, input.text!, emit);
        await saveSlots(conv.id, ctx.slots);
        const saved = await appendMessage(conv.id, { role: "assistant", content: turn.content, cards: turn.cards, suggestions: turn.suggestions });
        emit({ t: "done", id: saved.id });
      } catch (e) {
        console.error(`[chat:${scene.id}] turn failed`, e);
        emit({ t: "error", d: "抱歉，刚才没处理好，请再试一次～" });
        emit({ t: "suggest", d: [...scene.fallbackSuggestions] });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-cache, no-transform", "x-accel-buffering": "no" },
  });
}
