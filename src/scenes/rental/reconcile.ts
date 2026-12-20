import type { TurnWriter } from "@/core/scene";
import { ToolError } from "@/core/agent/tool";
import type { RentalMessageCard as Card } from "./cards";
import type { RentalCtx } from "./prompt";
import { checkStayCalendarAndQuoteTool, checkViewingSlotsTool } from "./tools";

/**
 * 文字“声称确认卡已生成 / 请点击确认”的识别（纯函数，便于单测）。
 * 只匹配“已经生成/更新好”与“点击确认/提交”这类承诺，不匹配“请选择时段”等正常引导语。
 */
const CLAIM_PATTERNS: readonly RegExp[] = [
  /(已|已经|帮您|为您|给您)[^。！？\n]{0,10}(生成|锁好|准备好|出好|创建|更新|改好)[^。！？\n]{0,12}(确认卡|确认单|预约单|意向单|草稿|预约|时段)/,
  /(点击|核对|查看)[^。！？\n]{0,8}(确认|提交|下方卡片)/,
  /确认提交/,
];

export function claimsConfirmCard(text: string): boolean {
  return CLAIM_PATTERNS.some((p) => p.test(text));
}

/** 这些卡片已经在等用户下一步操作（选时段/选日期/点确认/看状态），此时文字里的“请点击”是正常引导 */
const ACTIONABLE_CARD_TYPES = new Set(["rental_confirm", "viewing_slot_picker", "stay_calendar_quote", "rental_order_status"]);

/**
 * LLM 一轮结束后的一致性核对：文字声称“已生成确认卡/请点击确认”，但本轮没有任何可操作卡片
 * （模型没调用 preparePropertyOrder、工具报错、或收尾轮的工具调用被忽略）。
 *
 * 处理：不依据可能过期的草稿补发（会生成旧时间的确认卡），而是撤回错误的文字，
 * 保留本轮其他卡片，改为提示并重新下发可选时段/日历卡，让用户重新点选后由确定性通道生成确认卡。
 */
export async function reconcileRentalTurn(ctx: RentalCtx, out: TurnWriter<Card>): Promise<void> {
  const { content, cards } = out.turn;
  if (!content || !claimsConfirmCard(content)) return;
  if (cards.some((c) => ACTIONABLE_CARD_TYPES.has(c.type))) return;

  const draft = ctx.slots.orderDraft;
  const propertyId = draft?.propertyId ?? ctx.slots.explore?.activePropertyIds?.[0];
  const keep = [...cards];

  out.reset?.();
  if (keep.length) out.apply({ result: "ok", cards: keep });

  if (!propertyId) {
    out.say("抱歉，刚才的确认单还没有真正生成。请先告诉我想看哪一套房，我再帮您选时段并生成确认单。");
    return;
  }

  try {
    if (draft?.kind === "STAY") {
      const res = await checkStayCalendarAndQuoteTool.execute(ctx, { propertyId, days: ctx.slots.explore?.stayDays });
      out.apply(res);
    } else {
      const res = await checkViewingSlotsTool.execute(ctx, {
        propertyId,
        intent: draft?.intent,
        preferredMode: draft?.viewingMode,
      });
      out.apply(res);
    }
    out.say("抱歉，刚才的确认单还没有真正生成。请在下方重新选择具体时间，选好后我立即为您生成确认单：");
  } catch (err) {
    if (!(err instanceof ToolError)) throw err;
    out.say(`抱歉，刚才的确认单还没有真正生成：${err.message}`);
  }
}
