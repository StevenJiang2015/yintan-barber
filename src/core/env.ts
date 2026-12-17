import { z } from "zod";

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  APP_BASE_URL: z.string().default("http://localhost:3000"),
  SESSION_SECRET: z.string().min(32, "SESSION_SECRET 至少 32 位"),
  TOKEN_SECRET: z.string().min(32, "TOKEN_SECRET 至少 32 位"),
  CRON_SECRET: z.string().min(8),
  DEMO_MODE: z.string().default("false"),

  LLM_MODE: z.enum(["mock", "dashscope"]).default("mock"),
  DASHSCOPE_API_KEY: z.string().default(""),
  DASHSCOPE_BASE_URL: z.string().default("https://dashscope.aliyuncs.com/compatible-mode/v1"),
  LLM_MODEL: z.string().default("qwen-plus"),
  LLM_FAST_MODEL: z.string().default("qwen-turbo"),
  LLM_EMBED_MODEL: z.string().default("text-embedding-v3"),
  LLM_EMBED_DIMENSIONS: z.coerce.number().int().min(64).max(2048).default(512),
  AI_DAILY_QUOTA: z.coerce.number().int().min(0).default(30),

  WECHAT_MODE: z.enum(["off", "test", "prod"]).default("off"),
  WECHAT_APPID: z.string().default(""),
  WECHAT_SECRET: z.string().default(""),
  WECHAT_TOKEN: z.string().default(""),
  WECHAT_TPL_GENERIC: z.string().default(""),

  SMS_MODE: z.enum(["mock", "aliyun"]).default("mock"),
  ALIYUN_ACCESS_KEY_ID: z.string().default(""),
  ALIYUN_ACCESS_KEY_SECRET: z.string().default(""),
  ALIYUN_SMS_SIGN_NAME: z.string().default(""),
  ALIYUN_SMS_TPL_CODE: z.string().default(""),
  ALIYUN_SMS_TPL_NOTIFY: z.string().default(""),

  IMAGE_BASE_URL: z.string().default(""),
  MEDIA_BASE_URL: z.string().default(""),
});

type Env = z.infer<typeof schema> & { demo: boolean; baseUrl: string };

let cached: Env | undefined;

/** 惰性读取并校验环境变量（避免构建期因缺少变量而失败） */
export function env(): Env {
  if (cached) return cached;
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`环境变量配置错误: ${issues}`);
  }
  cached = {
    ...parsed.data,
    demo: parsed.data.DEMO_MODE === "true",
    baseUrl: parsed.data.APP_BASE_URL.replace(/\/$/, ""),
  };
  return cached;
}
