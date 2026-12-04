import { z } from "zod";
import { db } from "@/lib/db";
import { fail, handle, parseBody, rateLimit } from "@/lib/http";
import { getOrCreateUser } from "@/lib/session";
import { appendMessage, getConversation, saveSlots, type Slots } from "@/lib/conversation";
import { moderateText } from "@/lib/adapters/moderation";
import { loadToolCtx, toStyleItem } from "@/lib/agent/tools";
import { runAction, runText, type Turn } from "@/lib/agent/runner";
import type { Card, ChatAction, StreamEvent } from "@/lib/cards";

export const maxDuration = 60;

const body = z.object({
  text: z.string().trim().min(1).max(300).optional(),
  action: z
    .discriminatedUnion("type", [
      z.object({ type: z.literal("quick"), name: z.enum(["styles", "book", "shop", "mine"]) }),
      z.object({ type: z.literal("pick_style"), styleId: z.string() }),
      z.object({ type: z.literal("show_styles"), gender: z.enum(["male", "female"]).optional() }),
    ])
    .optional(),
});

const QUICK_LABEL = { styles: "✂️ 看发型", book: "📅 我要预约", shop: "🏠 门店信息", mine: "我的预约" } as const;

/** 对话接口：返回 NDJSON 流（每行一个 StreamEvent）。文本走 Agent；卡片点击/快捷按钮走确定性通道。 */
export const POST = handle(async (req: Request) => {
  const input = await parseBody(req, body);
  if (!input.text && !input.action) throw fail(400, "bad_request", "消息不能为空");
  const user = await getOrCreateUser();
  rateLimit(`chat:${user.id}`, 20, 60000);

  if (input.text) {
    const mod = await moderateText(input.text);
    if (!mod.ok) throw fail(400, "content_rejected", "这条消息暂时无法处理，换个说法试试");
  }

  const conv = await getConversation(user.id);
  const slots = (conv.slots ?? {}) as Slots;
  const action = input.action as ChatAction | undefined;

  // 先保存用户侧消息（卡片点击也以“可见的精简气泡”记录，保证对话记录完整）
  if (input.text) {
    await appendMessage(conv.id, { role: "user", content: input.text });
  } else if (action?.type === "pick_style") {
    const style = await db.style.findUnique({ where: { id: action.styleId }, include: { service: true } });
    if (style) await appendMessage(conv.id, { role: "user", cards: [{ type: "picked_style", style: toStyleItem(style) }] });
  } else if (action?.type === "quick") {
    await appendMessage(conv.id, { role: "user", content: QUICK_LABEL[action.name] });
  } else if (action?.type === "show_styles") {
    await appendMessage(conv.id, { role: "user", content: action.gender === "female" ? "看女士发型" : action.gender === "male" ? "看男士发型" : "看发型" });
  }

  const ctx = await loadToolCtx(user, slots);
  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      const emit = (e: StreamEvent) => controller.enqueue(encoder.encode(`${JSON.stringify(e)}\n`));
      try {
        let turn: Turn;
        if (input.text && slots.reviewBookingId) {
          turn = await captureReviewComment(slots, input.text, emit);
        } else if (action) {
          turn = await runAction(ctx, action, emit);
        } else {
          turn = await runText(ctx, conv.id, input.text!, emit);
        }
        await saveSlots(conv.id, ctx.slots);
        const saved = await appendMessage(conv.id, { role: "assistant", content: turn.content, cards: turn.cards, suggestions: turn.suggestions });
        emit({ t: "done", id: saved.id });
      } catch (e) {
        console.error("[chat] turn failed", e);
        emit({ t: "error", d: "抱歉，刚才没处理好，请再试一次～" });
        emit({ t: "suggest", d: ["看发型", "我要预约", "门店信息"] });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-cache, no-transform", "x-accel-buffering": "no" },
  });
});

/** 评价追问：打分后的下一句话作为“感受”写入评价（星级由按钮确定性写入，不经 AI 解析） */
async function captureReviewComment(slots: Slots, text: string, emit: (e: StreamEvent) => void): Promise<Turn> {
  const bookingId = slots.reviewBookingId!;
  slots.reviewBookingId = undefined;
  const skip = /^(跳过|不用了|算了|没有)$/.test(text.trim());
  if (!skip) await db.review.update({ where: { bookingId }, data: { comment: text.slice(0, 300) } });
  const content = skip ? "好的，期待下次再见！" : "收到，谢谢你的反馈🙏 已转达给店家！";
  emit({ t: "text", d: content });
  const cards: Card[] = [];
  return { content, cards, suggestions: [] };
}
