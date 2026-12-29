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
  LLM_ASR_MODEL: z.string().default("paraformer-v2"),
  LLM_VLM_MODEL: z.string().default("qwen-vl-plus"),
  AI_DAILY_QUOTA: z.coerce.number().int().min(0).default(30),
  /** 单 IP 每日 AI 调用配额（防止丢 Cookie 换号绕过单用户日配额；0 表示不限制） */
  AI_DAILY_IP_QUOTA: z.coerce.number().int().min(0).default(120),
  /** 平台全局每日 AI 调用硬上限（所有用户、场景共用，防分布式刷账单；0 表示不限制） */
  AI_DAILY_GLOBAL_QUOTA: z.coerce.number().int().min(0).default(2000),
  /** 聚合态（无商户参数）每日 AI 对比摘要上限（0 表示不限制） */
  AI_COMPARE_DAILY_AGG_QUOTA: z.coerce.number().int().min(0).default(500),

  WECHAT_MODE: z.enum(["off", "test", "prod"]).default("off"),
  WECHAT_APPID: z.string().default(""),
  WECHAT_SECRET: z.string().default(""),
  WECHAT_TOKEN: z.string().default(""),
  /** 公众号「安全模式」EncodingAESKey（43 位）；配置后回调强制要求 encrypt_type=aes */
  WECHAT_AES_KEY: z.string().default(""),
  WECHAT_TPL_GENERIC: z.string().default(""),

  SMS_MODE: z.enum(["mock", "aliyun"]).default("mock"),
  ALIYUN_ACCESS_KEY_ID: z.string().default(""),
  ALIYUN_ACCESS_KEY_SECRET: z.string().default(""),
  ALIYUN_SMS_SIGN_NAME: z.string().default(""),
  ALIYUN_SMS_TPL_CODE: z.string().default(""),
  ALIYUN_SMS_TPL_NOTIFY: z.string().default(""),

  IMAGE_BASE_URL: z.string().default(""),
  MEDIA_BASE_URL: z.string().default(""),
  /** 阿里云 CDN A 型 URL 鉴权主 Key（为空时不签名：仅 DEMO_MODE 下返回原始直链，生产直接降级封面） */
  MEDIA_CDN_AUTH_KEY: z.string().default(""),
  /** CDN 控制台配置的鉴权有效时长（秒），用于把单条签名的实际过期时间收敛到按视频时长计算的 TTL */
  MEDIA_CDN_AUTH_TTL: z.coerce.number().int().min(60).max(31_536_000).default(1800),
  /** 视频上传码率上限（kbps），用于按时长估算单次播放流量 */
  VIDEO_MAX_KBPS: z.coerce.number().int().min(200).max(20_000).default(3400),
  /** 阿里云 OSS 直传与服务端临时签名（未配置 OSS_BUCKET 时走本地 mock 上传模式） */
  OSS_REGION: z.string().default("oss-cn-qingdao"),
  OSS_BUCKET: z.string().default(""),
  /** 可选独立图片/封面公读 Bucket；留空则复用 OSS_BUCKET（单 Bucket 用 Policy 放行 posters/*） */
  OSS_IMAGE_BUCKET: z.string().default(""),
  OSS_ENDPOINT: z.string().default(""),
  OSS_ACCESS_KEY_ID: z.string().default(""),
  OSS_ACCESS_KEY_SECRET: z.string().default(""),
  /** 平台运维企微群机器人（视频流量对账告警等） */
  OPS_WECOM_WEBHOOK: z.string().default(""),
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
