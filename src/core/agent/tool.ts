import type OpenAI from "openai";
import { z } from "zod";

/**
 * 架构级安全边界：AI 工具只允许只读查询（read）、会话草稿更新（draft）与生成签名确认卡（propose）。
 * 刻意不提供 "write"——任何写库业务变更都只能由用户点击卡片后经确定性业务接口完成。
 */
export type ToolKind = "read" | "draft" | "propose";
const ALLOWED_KINDS = new Set<ToolKind>(["read", "draft", "propose"]);

/** 本轮工具登记到确定性事实账本的关键事实，供 V5a 输出核验使用 */
export type ToolFacts = {
  amountsCents?: number[];
  discountLabels?: string[];
  entityNames?: string[];
  ragTopScore?: number;
};

export type ToolOutput<TCard = never> = {
  result: unknown;
  cards?: TCard[];
  suggestions?: string[];
  facts?: ToolFacts;
};

/** 工具执行期可选运行时回调与开关（如向前端推送 status 进度提示、降级路径跳过 Embedding） */
export type ToolRuntime = {
  status?: (text: string) => void;
  /** 跳过付费 Embedding 调用（用于 0-Token 快捷动作、mock 与超配额降级路径） */
  skipEmbed?: boolean;
};

export interface ToolDef<Ctx, out TCard = never> {
  readonly name: string;
  readonly description: string;
  readonly kind: ToolKind;
  readonly schema: z.ZodType;
  /** 由 schema 自动导出的 JSON Schema（单一事实来源，不手写第二份） */
  readonly parameters: OpenAI.FunctionParameters;
  /** 统一执行入口：清洗 LLM 常见的 null 可选参数、经 Zod 校验后再调用实现 */
  execute(ctx: Ctx, rawArgs?: unknown, runtime?: ToolRuntime): Promise<ToolOutput<TCard>>;
}

/** 部分兼容模型会对未填的可选字段输出 null；在进入 Zod 校验前统一剥离顶层 null/undefined */
export function stripNullishFields(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  return Object.fromEntries(
    Object.entries(raw as Record<string, unknown>).filter(([, v]) => v !== null && v !== undefined),
  );
}

/**
 * 定义单个工具：Zod schema 同时承担「服务端入参校验」与「生成大模型 Function Calling JSON Schema」。
 */
export function defineTool<S extends z.ZodType, Ctx, TCard = never>(spec: {
  name: string;
  description: string;
  kind: ToolKind;
  schema: S;
  run: (ctx: Ctx, args: z.infer<S>, runtime?: ToolRuntime) => Promise<ToolOutput<TCard>>;
}): ToolDef<Ctx, TCard> {
  if (!ALLOWED_KINDS.has(spec.kind)) {
    throw new Error(`工具 "${spec.name}" 的 kind 非法（只允许 read、draft 或 propose）`);
  }
  const rawSchema = z.toJSONSchema(spec.schema, { target: "draft-7" }) as Record<string, unknown>;
  const rest = { ...rawSchema };
  delete rest.$schema;

  return {
    name: spec.name,
    description: spec.description,
    kind: spec.kind,
    schema: spec.schema,
    parameters: rest as OpenAI.FunctionParameters,
    async execute(ctx: Ctx, rawArgs?: unknown, runtime?: ToolRuntime) {
      const cleaned = stripNullishFields(rawArgs ?? {});
      const args = spec.schema.parse(cleaned);
      return spec.run(ctx, args, runtime);
    },
  };
}

/** 校验工具列表无重名、无越权类型，并导出为 OpenAI ChatCompletionFunctionTool 数组 */
export function toOpenAITools<Ctx, TCard>(tools: readonly ToolDef<Ctx, TCard>[]): OpenAI.ChatCompletionFunctionTool[] {
  const seen = new Set<string>();
  return tools.map((tool) => {
    if (seen.has(tool.name)) throw new Error(`重复的工具名称: ${tool.name}`);
    if (!ALLOWED_KINDS.has(tool.kind)) throw new Error(`工具 "${tool.name}" 的 kind 非法`);
    seen.add(tool.name);
    return {
      type: "function" as const,
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      },
    };
  });
}

/** 可安全回传给模型（并可能转述给用户）的工具错误 */
export class ToolError extends Error {}

/** 非预期异常（数据库、内部错误等）统一替换为该提示，原始错误只写服务端日志 */
export const GENERIC_TOOL_ERROR = "工具暂时不可用，请稍后再试或换个方式询问";

/** 把工具错误格式化为模型易读的简短提示；只透出校验错误与 ToolError，其余一律脱敏 */
export function formatToolError(err: unknown): string {
  if (err instanceof z.ZodError) {
    return err.issues.map((i) => `${i.path.length ? `${i.path.join(".")}: ` : ""}${i.message}`).join("; ");
  }
  if (err instanceof ToolError) return err.message;
  return GENERIC_TOOL_ERROR;
}

/** 工具结果回填模型的最大字符数，超出后只保留预览，防止 token 失控 */
export const MAX_TOOL_RESULT_CHARS = 4000;

export function serializeToolResult(result: unknown, max = MAX_TOOL_RESULT_CHARS): string {
  const json = JSON.stringify(result ?? null) ?? "null";
  if (json.length <= max) return json;
  return JSON.stringify({ truncated: true, originalChars: json.length, preview: json.slice(0, max) });
}

/** 跨场景通用工具：下发 2-4 个一键快捷回复选项 */
export function createSuggestRepliesTool<Ctx, TCard>(): ToolDef<Ctx, TCard> {
  return defineTool({
    name: "suggestReplies",
    description: "给用户 2-4 个一键回复选项（如 1人/2人/3人），每个不超过 8 个字",
    kind: "read",
    schema: z.object({
      options: z.array(z.string().max(16)).min(1).max(4).describe("2-4 个简短的一键回复候选项"),
    }),
    async run(_ctx, args) {
      return { result: "ok", suggestions: args.options };
    },
  });
}
