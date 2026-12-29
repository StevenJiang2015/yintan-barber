import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { User } from "@/generated/prisma/client";
import { moderateText } from "../adapters/moderation";
import type { StreamEvent } from "../cards";
import { appendMessage, getConversation, saveSlots } from "../conversation";
import { fail } from "../http";
import { recordAgentTrace } from "../llm";
import { checkRateLimit, consumeAiGuardQuotas } from "../quota";
import { DEFAULT_SCENE_SCOPE, type Scene, type TurnTraceMeta } from "../scene";
import { maybeRefreshSummary } from "./context";
import { runSceneAction, runSceneTextWithMeta, type RunMeta } from "./runner";

// 与场景无关的对话管线：
// 跨实例限流 → 内容安全 → 作用域解析 → 动作校验 → 用户消息入库 → 运行场景 → 流式输出 → 槽位/回复/AgentTrace 入库 + 异步摘要。

export const chatEnvelopeSchema = z
  .object({
    scene: z.string().max(64).optional(),
    scope: z
      .record(z.string().max(64), z.string().max(128))
      .refine((obj) => Object.keys(obj).length <= 10, "scope 参数过多")
      .optional(),
    text: z.string().trim().min(1).max(300).optional(),
    action: z.unknown().optional(),
  })
  .strict();
export type ChatEnvelope = z.infer<typeof chatEnvelopeSchema>;

export type HandleChatOptions = {
  /** 可选后台任务调度器（Next.js Route Handler 中传 after，测试中缺省直接忽略或异步执行） */
  scheduleBackground?: (fn: () => Promise<void> | void) => void;
  /** 可信客户端 IP（来自反向代理 X-Real-IP，供分层 AI 日配额使用） */
  ip?: string;
};

export async function handleChatTurn<Ctx extends { slots: TSlots }, TSlots extends Record<string, unknown>, TAction, TCard>(
  scene: Scene<Ctx, TSlots, TAction, TCard>,
  user: User,
  input: ChatEnvelope,
  opts: HandleChatOptions = {},
): Promise<Response> {
  if (!input.text && input.action === undefined) throw fail(400, "bad_request", "消息不能为空");
  await checkRateLimit(`chat:${user.id}`, 20, 60_000);
  if (opts.ip) {
    await checkRateLimit(`chat-ip:${opts.ip.slice(0, 64)}`, 40, 60_000);
  }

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

  const scope = scene.resolveScope ? scene.resolveScope(input.scope) : DEFAULT_SCENE_SCOPE;
  const conv = await getConversation(user.id, scene.id, undefined, scope.scopeKey);
  const slots = (conv.slots ?? {}) as TSlots;

  // 先保存用户侧消息（卡片点击也由场景转成“可见的精简气泡”，保证对话记录完整）
  if (action !== undefined) {
    await appendMessage(conv.id, { role: "user", ...(await scene.userMessageForAction(action)) });
  } else {
    await appendMessage(conv.id, { role: "user", content: input.text });
  }

  const ctx = await scene.loadContext(user, slots, scope);
  const requestId = randomUUID();
  const startedAt = Date.now();
  const encoder = new TextEncoder();

  const runBg = (fn: () => Promise<void>) => {
    if (opts.scheduleBackground) {
      opts.scheduleBackground(fn);
    } else {
      void fn().catch(() => {});
    }
  };

  const stream = new ReadableStream({
    async start(controller) {
      const emit = (e: StreamEvent<TCard>) => controller.enqueue(encoder.encode(`${JSON.stringify(e)}\n`));
      let meta: RunMeta | undefined;
      let actionMeta: TurnTraceMeta | undefined;
      let ok = true;
      try {
        const turn =
          action !== undefined
            ? await runSceneAction(scene, ctx, action, emit, { clientIp: opts.ip }).then((t) => {
                actionMeta = t.traceMeta;
                return t;
              })
            : await runSceneTextWithMeta(scene, ctx, conv.id, input.text!, emit, {
                summary: conv.summary,
                consumeAiQuota: () => consumeAiGuardQuotas({ userId: user.id, sceneId: scene.id, ip: opts.ip }),
              }).then((r) => {
                meta = r.meta;
                return r.turn;
              });

        await saveSlots(conv.id, ctx.slots);
        const saved = await appendMessage(conv.id, {
          role: "assistant",
          content: turn.content,
          cards: turn.cards,
          suggestions: turn.suggestions,
          toolTrace: turn.toolTrace,
        });
        emit({ t: "done", id: saved.id });
      } catch (e) {
        ok = false;
        console.error(`[chat:${scene.id}] turn failed`, e);
        emit({ t: "error", d: "抱歉，刚才没处理好，请再试一次～" });
        emit({ t: "suggest", d: [...scene.fallbackSuggestions] });
      } finally {
        controller.close();
        const totalMs = Date.now() - startedAt;
        runBg(async () => {
          const isAction = action !== undefined;
          await recordAgentTrace({
            requestId,
            conversationId: conv.id,
            sceneId: scene.id,
            scopeKey: scope.scopeKey,
            providerId: scope.providerId ?? null,
            channel: isAction ? (actionMeta?.channel ?? "action") : (meta?.channel ?? "fallback"),
            model: isAction ? (actionMeta?.model ?? null) : (meta?.model ?? null),
            toolRounds: isAction ? 0 : (meta?.toolRounds ?? 0),
            toolCalls: isAction ? [] : (meta?.toolCalls ?? []),
            usage: isAction ? actionMeta?.usage : meta?.usage,
            ragTopScore: isAction ? (actionMeta?.ragTopScore ?? null) : (meta?.ragTopScore ?? null),
            factCheckMismatch: isAction ? (actionMeta?.factCheckMismatch ?? false) : (meta?.factCheckMismatch ?? false),
            ttftMs: isAction ? (actionMeta?.ttftMs ?? null) : (meta?.ttftMs ?? null),
            totalMs,
            ok,
            fallbackReason: isAction ? (actionMeta?.fallbackReason ?? null) : (meta?.fallbackReason ?? null),
          });
          if (ok && action === undefined && meta?.channel === "llm") {
            await maybeRefreshSummary(conv.id);
          }
        });
      }
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "application/x-ndjson; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      "x-accel-buffering": "no",
    },
  });
}
