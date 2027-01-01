import type OpenAI from "openai";
import { z } from "zod";
import { db } from "@/core/db";
import { getLlmClient, isLlmEnabled, resolveModel } from "@/core/llm";
import { fmtPrice } from "@/core/time";
import type { OrderAiBriefing, RentalSlots } from "../cards";
import { diffIsoDays, formatIsoDateUtc } from "./config";

const briefingSchema = z.object({
  tags: z.array(z.string().min(1).max(24)).max(8),
  summary: z.string().min(1).max(220),
  opener: z.string().min(1).max(120),
  comparedTitles: z.array(z.string().min(1).max(80)).max(5).optional(),
  source: z.enum(["llm", "rule"]),
  generatedAt: z.string().min(1),
});

const llmBriefingSchema = z.object({
  summary: z.string().trim().min(4).max(180),
  opener: z.string().trim().min(4).max(90),
});

export function parseOrderAiBriefing(raw: unknown): OrderAiBriefing | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const parsed = briefingSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

export type RuleBriefingInput = {
  kind: "VIEWING" | "STAY";
  intent: "SALE" | "RENT";
  viewingMode?: "IN_PERSON" | "VIDEO" | null;
  propertyTitle: string;
  communityName: string;
  checkIn?: Date | null;
  checkOut?: Date | null;
  guests: number;
  estPriceCents?: number | null;
  remark?: string | null;
  preferences?: RentalSlots["preferences"];
  comparedTitles?: string[];
  userMessages?: string[];
  now?: Date;
};

/** 纯函数：基于结构化槽位与订单事实拼装零 Token、零幻觉的客户跟进简报 */
export function buildRuleOrderBriefing(input: RuleBriefingInput): OrderAiBriefing {
  const tags: string[] = [];
  const p = input.preferences;

  if (input.kind === "STAY") tags.push("短租/旅居");
  else if (input.intent === "RENT") tags.push("租前看房");
  else tags.push("买卖看房");

  if (input.kind === "VIEWING" && input.viewingMode === "VIDEO") tags.push("视频带看");
  else if (input.kind === "VIEWING" && input.viewingMode === "IN_PERSON") tags.push("实地看房");

  if (p?.maxBudgetWan) tags.push(`预算≤${p.maxBudgetWan}万`);
  else if (p?.maxDailyCents) tags.push(`日租≤${Math.round(p.maxDailyCents / 100)}元`);

  if (p?.bedrooms) tags.push(`${p.bedrooms}居`);
  if (p?.hasElevator) tags.push("要电梯");
  if (p?.hasCentralHeating) tags.push("集中供暖");
  if (p?.seaView) tags.push("看海");
  if (input.guests > 1) tags.push(`${input.guests}人`);

  const compared = (input.comparedTitles ?? []).filter(Boolean).slice(0, 3);
  const parts: string[] = [];

  if (input.kind === "STAY" && input.checkIn && input.checkOut) {
    const days = diffIsoDays(formatIsoDateUtc(input.checkIn), formatIsoDateUtc(input.checkOut));
    parts.push(
      `客户提交「${input.communityName} · ${input.propertyTitle}」${days} 晚短租意向${input.estPriceCents ? `（估算 ${fmtPrice(input.estPriceCents)}）` : ""}。`,
    );
  } else {
    const modeLabel = input.viewingMode === "VIDEO" ? "微信视频带看" : "实地看房";
    parts.push(`客户预约${modeLabel}「${input.communityName} · ${input.propertyTitle}」。`);
  }

  if (compared.length) {
    parts.push(`此前还对比/关注过：${compared.join("、")}。`);
  }

  const lastQuestions = (input.userMessages ?? [])
    .map((m) => m.trim())
    .filter((m) => m.length >= 4 && !/^(查看|切换|预约|选择|按住|我的)/.test(m))
    .slice(-2);

  if (input.remark?.trim()) {
    parts.push(`客户备注：${input.remark.trim()}。`);
  } else if (lastQuestions.length) {
    parts.push(`对话中重点关注：“${lastQuestions.join("”；“").slice(0, 90)}”。`);
  } else if (!compared.length && tags.length <= 2) {
    parts.push("客户直接从房源卡发起，暂未在对话中补充其他偏好。");
  }

  const openerTag =
    p?.hasCentralHeating
      ? "供暖与过冬居住"
      : p?.hasElevator
        ? "电梯与楼层采光"
        : p?.seaView
          ? "景观与朝向"
          : input.kind === "STAY"
            ? "入住日期与配套"
            : "户型与实地细节";

  const opener =
    input.kind === "STAY"
      ? `您好，看到您刚提交了「${input.communityName}」的短租意向，我先和您核对下${openerTag}与到店时间～`
      : `您好，看到您预约看「${input.communityName}」这套房，您之前挺关注${openerTag}，我提前帮您准备好细节啦～`;

  return {
    tags: tags.slice(0, 6),
    summary: parts.join("").slice(0, 220),
    opener: opener.slice(0, 120),
    ...(compared.length ? { comparedTitles: compared } : {}),
    source: "rule",
    generatedAt: (input.now ?? new Date()).toISOString(),
  };
}

/** 纯函数：生成外部通知附带的 1 行浓缩摘要（≤ 60 字） */
export function formatBriefingNotifyLine(briefing: OrderAiBriefing | null | undefined): string {
  if (!briefing) return "";
  const tagText = briefing.tags.slice(0, 4).join("/");
  const extra = briefing.comparedTitles?.length ? ` · 对比过${briefing.comparedTitles.length}套` : "";
  const line = `${tagText}${extra}`.trim();
  return line.slice(0, 60);
}

/**
 * 异步确保订单已生成并缓存 AI 跟进简报（在 notify 任务内调用，只算 1 次）：
 * - 已有缓存直接返回；
 * - 零对话直接落库纯规则简报（0 Token）；
 * - 有对话且启用真实 LLM 时调用 fast 模型浓缩诉求与开场白，失败自动回退纯规则简报。
 */
export async function ensureOrderAiBriefing(orderId: string): Promise<OrderAiBriefing | null> {
  const order = await db.propertyOrder.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      userId: true,
      providerId: true,
      propertyId: true,
      extraPropertyIds: true,
      kind: true,
      intent: true,
      viewingMode: true,
      checkIn: true,
      checkOut: true,
      guests: true,
      estPriceCents: true,
      remark: true,
      scopeKey: true,
      aiBriefing: true,
      property: { select: { title: true, community: { select: { name: true } } } },
    },
  });
  if (!order) return null;

  const cached = parseOrderAiBriefing(order.aiBriefing);
  if (cached) return cached;

  const conv = await db.conversation.findUnique({
    where: {
      userId_sceneId_scopeKey: {
        userId: order.userId,
        sceneId: "rental",
        scopeKey: order.scopeKey,
      },
    },
    select: { id: true, slots: true, summary: true },
  });

  const slots = (conv?.slots ?? {}) as RentalSlots;
  const userMsgs = conv
    ? (
        await db.message.findMany({
          where: { conversationId: conv.id, role: "user" },
          orderBy: { createdAt: "desc" },
          take: 10,
          select: { content: true },
        })
      )
        .reverse()
        .map((m) => m.content?.trim() ?? "")
        .filter(Boolean)
    : [];

  const comparedIds = Array.from(
    new Set([...(order.extraPropertyIds ?? []), ...(slots.explore?.activePropertyIds ?? [])]),
  )
    .filter((id) => id && id !== order.propertyId)
    .slice(0, 3);

  const comparedRows = comparedIds.length
    ? await db.property.findMany({
        where: { id: { in: comparedIds }, providerId: order.providerId },
        select: { title: true },
      })
    : [];
  const comparedTitles = comparedRows.map((r) => r.title);

  let briefing = buildRuleOrderBriefing({
    kind: order.kind,
    intent: order.intent,
    viewingMode: order.viewingMode,
    propertyTitle: order.property.title,
    communityName: order.property.community.name,
    checkIn: order.checkIn,
    checkOut: order.checkOut,
    guests: order.guests,
    estPriceCents: order.estPriceCents,
    remark: order.remark,
    preferences: slots.preferences,
    comparedTitles,
    userMessages: userMsgs,
  });

  if (isLlmEnabled() && userMsgs.length > 0) {
    try {
      const client = getLlmClient();
      const contextLines = [
        `目标房源：${order.property.community.name} · ${order.property.title}`,
        `预约类型：${order.kind === "STAY" ? "短租/旅居" : order.viewingMode === "VIDEO" ? "微信视频带看" : "实地看房"}`,
        comparedTitles.length ? `曾对比房源：${comparedTitles.join("、")}` : "",
        slots.preferences ? `偏好槽位：${JSON.stringify(slots.preferences)}` : "",
        conv?.summary ? `历史摘要：${conv.summary}` : "",
        order.remark ? `客户备注：${order.remark}` : "",
        `客户近期原话：\n${userMsgs.map((u) => `- ${u}`).join("\n")}`,
      ]
        .filter(Boolean)
        .join("\n");

      const completion = await client.chat.completions.create(
        {
          model: resolveModel("fast"),
          temperature: 0.2,
          max_tokens: 220,
          response_format: { type: "json_object" },
          messages: [
            {
              role: "system",
              content:
                '你是房产顾问接单简报助手。请严格根据输入事实输出 JSON：{"summary":"2-3句不超过120字，总结客户核心诉求、对比房源与顾虑点","opener":"1句不超过60字的顾问首电自然开场白"}。严禁编造输入中未出现的价格、面积或房源名。',
            },
            { role: "user", content: contextLines },
          ],
          // 关闭深度思考，确保快模型亚秒级返回
          enable_thinking: false,
        } as OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming & { enable_thinking?: boolean },
        { timeout: 15_000 },
      );

      const rawText = completion.choices[0]?.message?.content?.trim();
      if (rawText) {
        const parsed = llmBriefingSchema.safeParse(JSON.parse(rawText));
        if (parsed.success) {
          briefing = {
            ...briefing,
            summary: parsed.data.summary,
            opener: parsed.data.opener,
            source: "llm",
          };
        }
      }
    } catch (err) {
      console.warn("[rental:briefing] LLM summary failed, falling back to rule briefing", err);
    }
  }

  await db.propertyOrder.update({
    where: { id: order.id },
    data: { aiBriefing: briefing },
  });
  return briefing;
}
