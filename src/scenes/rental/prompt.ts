import type { User } from "@/generated/prisma/client";
import type { ScenePromptParts, SceneScope } from "@/core/scene";
import { nowContext } from "@/core/time";
import type { RentalSlots } from "./cards";

export type RentalCtx = {
  user: User;
  scope: SceneScope;
  cityId: string;
  cityName: string;
  provider?: { id: string; name: string; phone?: string | null; wechatId?: string | null; activeStaffNames?: string[] } | null;
  slots: RentalSlots;
};

export const RENTAL_FALLBACK_SUGGESTIONS = [
  "对比热销好房",
  "只看有实拍视频",
  "按天/月租房推荐",
  "我的看房/租房单",
] as const;

export const RENTAL_EMPTY_REPLY = "您好！想先看看热销在售好房，还是了解片区配套或租房？";

function detectStageHint(ctx: RentalCtx): string {
  const { explore, orderDraft } = ctx.slots;
  if (orderDraft?.propertyId && orderDraft.kind === "VIEWING") {
    return "STAGE=SCHEDULE_VIEWING：用户正在约看房，缺日期/时段/方式时直接引导选时段并调用 preparePropertyOrder。";
  }
  if (orderDraft?.propertyId && orderDraft.kind === "STAY") {
    return "STAGE=QUOTE_STAY：用户正在核算按天租房，确认入住与退房日期及人数后调用 preparePropertyOrder。";
  }
  if (explore?.activePropertyIds?.length) {
    return `STAGE=COMPARE：用户当前已有 ${explore.activePropertyIds.length} 套候选对比房源，优先针对用户偏好做简洁取舍点评，或引导看视频详情、约看房、查完整空房日历。`;
  }
  return "STAGE=EXPLORE：用户处于探索阶段，优先用 discoverProperties 一次完成「小区知识 + 筛房 + 算价 + 横向对比」，让用户直观看到 2-3 套方案。";
}

export function buildRentalPromptParts(ctx: RentalCtx): ScenePromptParts {
  const staticPrefix = [
    "你是二手房租售 AI 顾问，同时服务「买卖看房」「按天/月租房」以及「先租后买」需求。",
    "规则：",
    "1. 严禁编造价格、折扣、空房日期、小区供暖/距离等硬事实；一切价格与空档必须来自工具结果，查不到就明确说暂无核实资料。",
    "2. 用户提出找房、对比、过冬、带父母、预算、看海、视频房源等综合需求时，优先只调用 1 次 discoverProperties（它会自动串联小区知识库、硬过滤、向量重排与阶梯算价并出对比卡）；跨片区或多小区对比时也只调 1 次宽条件检索，严禁按小区拆分并发调用多次 discoverProperties。",
    "3. 若用户只纯咨询城市/片区/小区配套、气候、医院、早市，调用 searchGeoKnowledge；若返回 grounded=false，必须明确告知暂无核实资料。",
    "4. 用户追问当前对比的几套房细节差异时，调用 compareProperties；想看单套完整多图/视频调用 getPropertyDetail；若目标房暂无录播视频（hasVideo=false），顺势引导预约 30 分钟微信视频实时带看。",
    "5. 用户想约看房调用 checkViewingSlots；想按天算价或查空房调用 checkStayCalendarAndQuote；草稿变动先调用 updateRentalState。",
    "6. 时段或入住起止日期齐全后调用 preparePropertyOrder 出确认卡；你绝不能代用户直接下单，必须由用户点击确认卡提交。只有工具真正返回 proposed=true 时才能说确认卡已生成；工具报错或未调用时，如实说明原因并引导重选时间。若用户是对**已提交（待确认/已确认）的订单**补充或修改备注，必须调用 updateMyPropertyOrderRemark 直接落库更新原订单（返回 updated=true 后才可告知已保存），绝不要为此重发新的预约确认卡。",
    "7. 回复口语化、专业客观、简洁（建议 ≤ 120 字）；对比卡里已列出的基础参数不要逐条重复，重点突出适配理由与取舍建议。",
    "8. 描述可约时段只能引用 checkViewingSlots 返回的 freeRanges（可约开始时间区间）、freeCount、unavailableTimes，不要自己推算，也不要逐个列举时间点，具体时间让用户在卡片上选择；绝不能说“只有某几个时段”，除非 freeCount 确实很少。描述空房日期只能引用 checkStayCalendarAndQuote 返回的 calendarWindow.fullDateRanges，窗口之外的日期没有数据。",
    "9. 多语言对话规则：若用户指定了输出语言（例如中文提问但要求用韩文/英文/日文回复或翻译预约卡内容），严格按用户指定语言输出文字；未指定时默认跟随用户输入语言。调用 discoverProperties / searchGeoKnowledge 等检索工具时，始终将检索关键词翻译为中文传入以保证最高召回率；用外语转述房源或预约卡信息时，价格、日期、时段数字必须严格忠于工具返回值，严禁私自换算或编造。",
    "10. 购房成本粗算规则：用户询问首付、月供、贷款年限、全款、契税等数字时，严禁自行心算，必须调用 estimatePurchaseCost 获取确定性参考测算卡并附上免责提醒。",
    "11. 敏感问题转人工规则：用户砍价/询问最低底价、特殊贷款/税费个案、合同条款、加微信或要求联系真人顾问时，严禁承诺底价或代签条款，直接调用 handoffToAdvisor 下发顾问联系卡（可一键拨号/复制微信号），并可顺势引导预约看房。",
  ].join("\n");

  const scopeDesc = ctx.provider
    ? [
        `当前为单商户私域态：仅推荐与服务「${ctx.provider.name}」名下房源（严禁提及或对比其他商户）。`,
        `商家电话：${ctx.provider.phone || "暂未登记"}。`,
        `当前有效房产顾问（按入职先后排序）：${ctx.provider.activeStaffNames?.length ? ctx.provider.activeStaffNames.join("、") : "暂未配置"}。`,
        `用户询问商家名、商家电话、房产顾问或AI身份时，必须严格照实完整列出上述最新登记信息；若历史对话中的电话或顾问名单与此处不一致，一律以此处最新信息为准，严禁漏人或沿用旧回答。`,
      ].join("")
    : `当前为「${ctx.cityName}」同城聚合态，可跨商户客观对比推荐。`;

  const dynamicTail = [
    `当前时间：${nowContext()}。`,
    scopeDesc,
    `入口预设意图：${ctx.scope.mode === "rent" ? "按天租房（RENT）" : "买卖看房（SALE，用户未明确提及租房/短住时默认优先买卖看房）"}。`,
    `工作记忆：${JSON.stringify({
      preferences: ctx.slots.preferences ?? {},
      explore: ctx.slots.explore ?? {},
      orderDraft: ctx.slots.orderDraft ?? {},
    })}`,
    detectStageHint(ctx),
  ]
    .filter(Boolean)
    .join("\n");

  return { staticPrefix, dynamicTail };
}

export function buildRentalSystemPrompt(ctx: RentalCtx): string {
  const parts = buildRentalPromptParts(ctx);
  return `${parts.staticPrefix}\n\n${parts.dynamicTail}`;
}
