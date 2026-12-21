import { env } from "../env";
import { estimateCostMicroCny, getLlmClient, isLlmEnabled, type TokenUsage } from "./client";

const DASHSCOPE_ASR_SUBMIT_URL = "https://dashscope.aliyuncs.com/api/v1/services/audio/asr/transcription";
const DASHSCOPE_TASK_URL = "https://dashscope.aliyuncs.com/api/v1/tasks";

export type AsrResult = {
  text: string;
  durationSec?: number;
  costMicroCny: number;
};

export type VlmResult = {
  text: string;
  usage: TokenUsage;
  costMicroCny: number;
};

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * 阿里云百炼异步音视频文件转写（默认 paraformer-v2，直接拉取临时签名 URL 提取音轨）。
 * 返回转写全文与粗估微元成本；单次最长轮询 90 秒。
 */
export async function transcribeAudioUrl(
  fileUrl: string,
  opts: { timeoutMs?: number; pollMs?: number } = {},
): Promise<AsrResult> {
  if (!isLlmEnabled()) {
    return { text: "", costMicroCny: 0 };
  }
  const e = env();
  const submitRes = await fetch(DASHSCOPE_ASR_SUBMIT_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${e.DASHSCOPE_API_KEY}`,
      "Content-Type": "application/json",
      "X-DashScope-Async": "enable",
    },
    body: JSON.stringify({
      model: e.LLM_ASR_MODEL,
      input: { file_urls: [fileUrl] },
      parameters: { language_hints: ["zh"] },
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const submitJson = (await submitRes.json().catch(() => ({}))) as {
    output?: { task_id?: string };
    code?: string;
    message?: string;
  };
  const taskId = submitJson.output?.task_id;
  if (!submitRes.ok || !taskId) {
    throw new Error(`ASR 提交失败: ${submitJson.code ?? submitRes.status} ${submitJson.message ?? ""}`.trim());
  }

  const deadline = Date.now() + (opts.timeoutMs ?? 90_000);
  const pollMs = opts.pollMs ?? 2_000;

  while (Date.now() < deadline) {
    await sleep(pollMs);
    const pollRes = await fetch(`${DASHSCOPE_TASK_URL}/${encodeURIComponent(taskId)}`, {
      headers: { Authorization: `Bearer ${e.DASHSCOPE_API_KEY}` },
      signal: AbortSignal.timeout(10_000),
    });
    const pollJson = (await pollRes.json().catch(() => ({}))) as {
      output?: {
        task_status?: string;
        message?: string;
        results?: Array<{
          subtask_status?: string;
          transcription_url?: string;
          message?: string;
        }>;
      };
    };
    const status = pollJson.output?.task_status;
    if (status === "FAILED" || status === "CANCELED") {
      throw new Error(`ASR 转写失败: ${pollJson.output?.message ?? status}`);
    }
    if (status === "SUCCEEDED") {
      const first = pollJson.output?.results?.[0];
      if (!first || first.subtask_status !== "SUCCEEDED" || !first.transcription_url) {
        return { text: "", costMicroCny: 0 };
      }
      const trRes = await fetch(first.transcription_url, { signal: AbortSignal.timeout(15_000) });
      if (!trRes.ok) throw new Error(`拉取转写结果失败 (${trRes.status})`);
      const trJson = (await trRes.json().catch(() => ({}))) as {
        properties?: { original_duration_in_milliseconds?: number };
        transcripts?: Array<{ text?: string }>;
      };
      const text = (trJson.transcripts ?? [])
        .map((t) => t.text?.trim() ?? "")
        .filter(Boolean)
        .join("\n")
        .trim();
      const durMs = trJson.properties?.original_duration_in_milliseconds;
      const durationSec = typeof durMs === "number" && durMs > 0 ? Math.ceil(durMs / 1000) : undefined;
      // paraformer-v2 参考单价约 0.00028 元/秒（280 微元/秒）
      const costMicroCny = (durationSec ?? 60) * 280;
      return { text, durationSec, costMicroCny };
    }
  }

  throw new Error("ASR 转写超时，请稍后重试或补充文字说明");
}

/**
 * 阿里云百炼多图视觉理解（默认 qwen-vl-plus，用于无声/纯 BGM 视频的关键帧视觉与字幕 OCR 兜底）。
 */
export async function describeVideoFrames(frameUrls: readonly string[], prompt: string): Promise<VlmResult> {
  if (!isLlmEnabled() || !frameUrls.length) {
    return { text: "", usage: { promptTokens: 0, cachedTokens: 0, completionTokens: 0 }, costMicroCny: 0 };
  }
  const e = env();
  const client = getLlmClient();
  const res = await client.chat.completions.create({
    model: e.LLM_VLM_MODEL,
    temperature: 0.2,
    max_tokens: 500,
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: prompt },
          ...frameUrls.map((url) => ({
            type: "image_url" as const,
            image_url: { url },
          })),
        ],
      },
    ],
  });
  const text = res.choices[0]?.message?.content?.trim() ?? "";
  const usage: TokenUsage = {
    promptTokens: res.usage?.prompt_tokens ?? 0,
    cachedTokens: 0,
    completionTokens: res.usage?.completion_tokens ?? 0,
  };
  return { text, usage, costMicroCny: estimateCostMicroCny(e.LLM_VLM_MODEL, usage) };
}
