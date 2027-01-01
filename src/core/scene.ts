import type { z } from "zod";
import type { User } from "@/generated/prisma/client";
import type { ToolDef, ToolOutput } from "./agent/tool";
import { toOpenAITools } from "./agent/tool";
import { DEFAULT_SCOPE_KEY } from "./conversation";
import type { JobHandlerMap } from "./jobs";
import type { ModelTier, TokenUsage, ToolCallTrace, TraceChannel } from "./llm";

/** 单轮动作内可选观测元数据（如房源勾选对比的单次精简 LLM 总结） */
export type TurnTraceMeta = {
  channel?: TraceChannel;
  model?: string;
  usage?: TokenUsage;
  ragTopScore?: number | null;
  factCheckMismatch?: boolean;
  ttftMs?: number | null;
  fallbackReason?: string;
};

export type Turn<TCard> = {
  content: string;
  cards: TCard[];
  suggestions: string[];
  toolTrace?: ToolCallTrace[];
  traceMeta?: TurnTraceMeta;
};

/** 场景作用域（由服务端根据入口参数解析，不可由大模型或客户端任意伪造） */
export type SceneScope = {
  scopeKey: string;
  cityId?: string;
  providerId?: string;
  mode?: string;
  /** 可选渠道归因参数（如 dy / xhs / sph / pyq / wx / other） */
  source?: string;
};

export const DEFAULT_SCENE_SCOPE: SceneScope = { scopeKey: DEFAULT_SCOPE_KEY };

/** 场景级大模型调用参数（均可选，缺省使用运行时默认值） */
export type SceneLlmConfig = {
  /** 总轮数（模型请求次数上限，含最后一轮禁用工具的强制收尾） */
  maxRounds?: number;
  /** 单次模型回复的 token 上限 */
  maxOutputTokens?: number;
};

/** 缓存友好型 System Prompt 拆分：静态前缀置顶吃 Prompt Cache，动态尾缀放最后 */
export type ScenePromptParts = {
  staticPrefix: string;
  dynamicTail: string;
};

/** 对话单轮输出写入器：支持流式边生成边推送到前端，结束后统一落库 */
export interface TurnWriter<TCard> {
  readonly turn: Turn<TCard>;
  /** 可信客户端 IP（来自反向代理 X-Real-IP，供动作内 AI 配额限流；本地无该头时为空） */
  readonly clientIp?: string;
  say(text: string): void;
  status?(text: string): void;
  reset?(): void;
  apply(output: ToolOutput<TCard>): void;
  suggest(options: readonly string[]): void;
}

/**
 * 业务场景插件契约（如 haircut / rental）。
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
  /** 暴露给大模型的工具集合（仅允许 read、draft 与 propose） */
  readonly tools: readonly ToolDef<Ctx, TCard>[];
  /** 异常或未命中意图时的默认快捷选项 */
  readonly fallbackSuggestions: readonly string[];
  /** 模型未产出文字也未产出卡片时的兜底回复 */
  readonly emptyReplyText: string;
  /** 场景的异步任务处理器（键为不带前缀的任务名，注册时自动加 "<id>." 前缀） */
  readonly jobHandlers?: JobHandlerMap;
  /** 可选：场景级大模型调用参数（总轮数、回复 token 上限） */
  readonly llm?: SceneLlmConfig;

  /** 可选：将前端传入的原始 URL 参数归一化为可信的 SceneScope（默认 scopeKey = "default"） */
  resolveScope?(raw?: Record<string, string | undefined>): SceneScope;
  /** 可选：统一场景启动数据（供 GET /api/scenes/[scene]/bootstrap 调用） */
  bootstrap?(user: User, scope: SceneScope): Promise<unknown>;
  /** 加载当前轮次的场景上下文（如门店、服务商、用户草稿槽位、作用域） */
  loadContext(user: User, slots: TSlots, scope?: SceneScope): Promise<Ctx>;
  /** 将前端卡片/按钮动作转换为可见的用户侧历史消息，保证对话记录完整可回放 */
  userMessageForAction(action: TAction): Promise<{ content?: string; cards?: TCard[] }>;
  /** 组装当前轮次的无状态系统提示词（未实现 buildPromptParts 时回退使用） */
  systemPrompt(ctx: Ctx): string;
  /** 可选：分段系统提示词（静态规则置顶吃前缀缓存 + 尾部动态记忆与阶段提示） */
  buildPromptParts?(ctx: Ctx): ScenePromptParts;
  /** 将历史消息中的卡片压缩为简短文本摘要，供大模型理解上下文 */
  formatCardForLLM(card: TCard): string;
  /** 可选的前置文本拦截（如评价打星后的单轮感受收集）；返回 true 表示本轮已处理完毕 */
  interceptText?(ctx: Ctx, text: string, out: TurnWriter<TCard>): Promise<boolean>;
  /** 可选的 0-Token 高置信度快路径（如常见指令短语直接响应）；返回 true 表示已处理 */
  tryFastPath?(ctx: Ctx, text: string, out: TurnWriter<TCard>): Promise<boolean>;
  /** 可选的双档模型路由选择（fast / main，缺省为 main） */
  selectModelTier?(ctx: Ctx, text: string): ModelTier;
  /** 确定性通道：处理按钮与卡片动作，不调用大模型 */
  runAction(ctx: Ctx, action: TAction, out: TurnWriter<TCard>): Promise<void>;
  /**
   * 可选：LLM 一轮结束后的「文字与卡片一致性」核对。
   * 例如模型文字声称“已生成确认卡”但本轮工具未成功产出卡片，场景可在此用确定性逻辑纠正或补发。
   */
  reconcileTurn?(ctx: Ctx, out: TurnWriter<TCard>): Promise<void>;
  /** 降级通道：LLM_MODE=mock、日配额熔断或大模型超时/报错时的规则兜底 */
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
