import type { Prisma } from "@/generated/prisma/client";
import { db } from "../db";
import { estimateCostMicroCny, type TokenUsage } from "./client";

export type TraceChannel = "action" | "fast_path" | "llm" | "fallback";

export type ToolCallTrace = {
  name: string;
  kind: "read" | "draft" | "propose";
  ms: number;
  ok: boolean;
  error?: string;
};

export type AgentTraceInput = {
  requestId: string;
  conversationId: string;
  sceneId: string;
  scopeKey: string;
  providerId?: string | null;
  channel: TraceChannel;
  model?: string | null;
  toolRounds?: number;
  toolCalls?: ToolCallTrace[];
  usage?: TokenUsage;
  ragTopScore?: number | null;
  factCheckMismatch?: boolean;
  ttftMs?: number | null;
  totalMs: number;
  ok: boolean;
  fallbackReason?: string | null;
};

/** 写入全链路 AgentTrace 账本（静默容错，绝不因观测写入失败影响主对话） */
export async function recordAgentTrace(input: AgentTraceInput): Promise<void> {
  const usage: TokenUsage = input.usage ?? { promptTokens: 0, cachedTokens: 0, completionTokens: 0 };
  const costMicroCny = estimateCostMicroCny(input.model, usage);
  try {
    await db.agentTrace.create({
      data: {
        requestId: input.requestId,
        conversationId: input.conversationId,
        sceneId: input.sceneId,
        scopeKey: input.scopeKey,
        providerId: input.providerId ?? null,
        channel: input.channel,
        model: input.model ?? null,
        toolRounds: input.toolRounds ?? 0,
        toolCalls: (input.toolCalls ?? []) as unknown as Prisma.InputJsonValue,
        promptTokens: usage.promptTokens,
        cachedTokens: usage.cachedTokens,
        completionTokens: usage.completionTokens,
        costMicroCny,
        ragTopScore: input.ragTopScore ?? null,
        factCheckMismatch: input.factCheckMismatch ?? false,
        ttftMs: input.ttftMs ?? null,
        totalMs: Math.max(0, Math.round(input.totalMs)),
        ok: input.ok,
        fallbackReason: input.fallbackReason ?? null,
      },
    });
  } catch (err) {
    console.warn("[trace] failed to persist AgentTrace", err);
  }
}
