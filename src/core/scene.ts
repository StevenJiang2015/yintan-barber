import type { z } from "zod";
import type { User } from "@/generated/prisma/client";
import { toOpenAITools, type ToolDef, type ToolOutput } from "./agent/tool";
import type { JobHandlerMap } from "./jobs";

export type Turn<TCard> = {
  content: string;
  cards: TCard[];
  suggestions: string[];
};

/** 对话单轮输出写入器：支持流式边生成边推送到前端，结束后统一落库 */
export interface TurnWriter<TCard> {
  readonly turn: Turn<TCard>;
  say(text: string): void;
  apply(output: ToolOutput<TCard>): void;
  suggest(options: readonly string[]): void;
}

/**
 * 业务场景插件契约（如 haircut / cleaning / repair / rental）。
 * 通用 Agent 运行时与路由只依赖此接口，不包含具体行业的提示词、工具、卡片或状态规则。
 */
export interface Scene<
  Ctx,
  TSlots extends Record<string, unknown>,
  TAction,
  TCard,
> {
  readonly id: string;
  readonly name: string;
  /** 结构化交互动作（快捷按钮、卡片点选）的入参校验 schema */
  readonly actionSchema: z.ZodType<TAction>;
  /** 暴露给大模型的工具集合（仅允许 read 与 propose） */
  readonly tools: readonly ToolDef<Ctx, TCard>[];
  /** 异常或未命中意图时的默认快捷选项 */
  readonly fallbackSuggestions: readonly string[];
  /** 模型未产出文字也未产出卡片时的兜底回复 */
  readonly emptyReplyText: string;
  /** 场景的异步任务处理器（键为不带前缀的任务名，注册时自动加 "<id>." 前缀） */
  readonly jobHandlers?: JobHandlerMap;

  /** 加载当前轮次的场景上下文（如门店、服务商、用户草稿槽位） */
  loadContext(user: User, slots: TSlots): Promise<Ctx>;
  /** 将前端卡片/按钮动作转换为可见的用户侧历史消息，保证对话记录完整可回放 */
  userMessageForAction(action: TAction): Promise<{ content?: string; cards?: TCard[] }>;
  /** 组装当前轮次的无状态系统提示词 */
  systemPrompt(ctx: Ctx): string;
  /** 将历史消息中的卡片压缩为简短文本摘要，供大模型理解上下文 */
  formatCardForLLM(card: TCard): string;
  /** 可选的前置文本拦截（如评价打星后的单轮感受收集）；返回 true 表示本轮已处理完毕 */
  interceptText?(ctx: Ctx, text: string, out: TurnWriter<TCard>): Promise<boolean>;
  /** 确定性通道：处理按钮与卡片动作，不调用大模型 */
  runAction(ctx: Ctx, action: TAction, out: TurnWriter<TCard>): Promise<void>;
  /** 降级通道：LLM_MODE=mock 或大模型超时/报错时的规则兜底 */
  runFallback(ctx: Ctx, text: string, out: TurnWriter<TCard>): Promise<void>;
}

/** 定义并校验场景插件（启动期即检查工具名称唯一性与安全边界） */
const SCENE_ID = /^[a-z][a-z0-9-]*$/;

export function defineScene<
  Ctx,
  TSlots extends Record<string, unknown>,
  TAction,
  TCard,
>(scene: Scene<Ctx, TSlots, TAction, TCard>): Scene<Ctx, TSlots, TAction, TCard> {
  if (!SCENE_ID.test(scene.id)) throw new Error(`场景 id 非法: ${scene.id}（只允许小写字母、数字、连字符）`);
  toOpenAITools(scene.tools);
  return scene;
}
