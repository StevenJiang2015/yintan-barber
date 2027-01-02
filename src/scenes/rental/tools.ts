import { z } from "zod";
import { defineTool, ToolError, type ToolDef } from "@/core/agent/tool";
import { db } from "@/core/db";
import { searchKnowledge } from "@/core/rag";
import { addDays, fmtPrice, todaySh } from "@/core/time";
import type { RentalIntent, RentalMessageCard as Card } from "./cards";
import { findAvailableUnit, getPropertyStayCalendar, mergeFullDateRanges } from "./domain/availability";
import { addIsoDays, parseRentConfig } from "./domain/config";
import { comparePropertiesByIds, discoverProperties, getPropertyDetailById } from "./domain/discovery";
import {
  eventActorKey,
  recordDemandUpdated,
  recordPropertyCompare,
  recordPropertyDetail,
  recordPropertyImpressions,
} from "./domain/events";
import { orderFullInclude, proposeStayOrder, proposeViewingOrder, toRentalOrderView, updateMyPropertyOrderRemark } from "./domain/order";
import { calculateStayQuote, factsFromQuote } from "./domain/pricing";
import { estimatePurchaseCost, factsFromPurchaseCost } from "./domain/purchase-cost";
import { getViewingSchedule, summarizeDaySlots } from "./domain/viewing";
import type { RentalCtx } from "./prompt";

// 房产场景 10 个工具：严格遵守 ToolKind = "read" | "draft" | "propose"（除本人待处理订单备注外不直写核心订单状态）
// 与 V0 租户闭包隔离（所有 Schema 物理上不接收 userId / cityId / providerId）。

export const searchGeoKnowledgeTool = defineTool({
  name: "searchGeoKnowledge",
  description: "查询城市/片区/小区配套、气候、冬季供暖、早市、医院与避坑攻略（无资料时返回 grounded=false）",
  kind: "read",
  schema: z.object({
    query: z.string().min(2).max(120).describe("用户关心的片区、小区或生活配套问题"),
    districtId: z.string().optional().describe("可选片区 ID"),
    communityId: z.string().optional().describe("可选小区 ID"),
  }),
  async run(ctx: RentalCtx, args, runtime) {
    runtime?.status?.("正在检索片区与小区权威资料…");
    const res = await searchKnowledge(args.query, {
      sceneId: "rental",
      cityId: ctx.cityId,
      districtId: args.districtId,
      communityId: args.communityId,
      topK: 4,
      skipEmbed: runtime?.skipEmbed,
    });
    if (!res.grounded) {
      return {
        result: { grounded: false, note: "知识库暂无相关核实资料，请明确告知用户暂未收录该信息，禁止编造。" },
        facts: { ragTopScore: res.topScore },
      };
    }
    return {
      result: {
        grounded: true,
        hits: res.hits.map((h) => ({
          title: h.title,
          heading: h.heading,
          excerpt: h.content.slice(0, 220),
        })),
      },
      cards: [
        {
          type: "knowledge_sources" as const,
          query: args.query,
          sources: res.hits.map((h) => ({
            title: h.title,
            heading: h.heading || undefined,
            excerpt: h.content,
            score: h.score,
          })),
        },
      ],
      facts: { ragTopScore: res.topScore },
    };
  },
});

export const discoverPropertiesTool = defineTool({
  name: "discoverProperties",
  description:
    "核心复合找房与对比工具：1 次调用串联共享小区 RAG 检索、硬条件过滤、零结果柔性松绑、视频摘要语义重排与按天阶梯算价，直接输出 2-3 套横向对比卡",
  kind: "read",
  schema: z.object({
    intent: z.enum(["SALE", "RENT"]).describe("SALE=买卖看房，RENT=按天/月租房"),
    geoQuery: z.string().max(120).optional().describe("片区/小区/生活配套需求，如 冬季集中供暖 买菜早市 医院"),
    listingQuery: z.string().max(120).optional().describe("房源硬软需求，如 电梯两居 带父母 看海 安静 做饭"),
    bedrooms: z.number().int().min(1).max(6).optional().describe("期望卧室数"),
    maxBudgetWan: z.number().positive().optional().describe("买房最高总价预算（万元）"),
    maxDailyYuan: z.number().positive().optional().describe("租房最高日价预算（元/晚）"),
    hasElevator: z.boolean().optional().describe("是否必须有电梯"),
    hasCentralHeating: z.boolean().optional().describe("是否必须通集中供暖"),
    seaView: z.boolean().optional().describe("是否要求看海"),
    hasVideo: z.boolean().optional().describe("是否仅看有实拍视频房源"),
    checkIn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("入住日期 YYYY-MM-DD"),
    checkOut: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("退房日期 YYYY-MM-DD"),
    stayDays: z.number().int().min(2).max(180).optional().describe("预计入住天数（未指定具体起止日期时使用）"),
  }),
  async run(ctx: RentalCtx, args, runtime) {
    const res = await discoverProperties(
      {
        cityId: ctx.cityId,
        scopeProviderId: ctx.scope.providerId,
        intent: args.intent,
        geoQuery: args.geoQuery,
        listingQuery: args.listingQuery,
        bedrooms: args.bedrooms,
        maxBudgetWan: args.maxBudgetWan,
        maxDailyCents: args.maxDailyYuan ? Math.round(args.maxDailyYuan * 100) : undefined,
        hasElevator: args.hasElevator,
        hasCentralHeating: args.hasCentralHeating,
        seaView: args.seaView,
        hasVideo: args.hasVideo,
        checkIn: args.checkIn,
        checkOut: args.checkOut,
        stayDays: args.stayDays,
        limit: 3,
        skipEmbed: runtime?.skipEmbed,
      },
      runtime?.status,
    );

    // 同步当前对比上下文，便于后续直接追问“第一套和第二套怎么选”
    ctx.slots.explore = {
      ...ctx.slots.explore,
      mode: args.intent,
      activePropertyIds: res.items.map((p) => p.id),
      activeCommunityIds: [...new Set(res.items.map((p) => p.communityId))],
      lastQuery: [args.geoQuery, args.listingQuery].filter(Boolean).join(" ") || undefined,
      checkIn: res.stayRange?.checkIn,
      checkOut: res.stayRange?.checkOut,
      stayDays: res.stayRange?.days ?? args.stayDays,
    };

    const cards: Card[] = [];
    if (res.items.length) {
      void recordPropertyImpressions(
        res.items.map((p) => ({ propertyId: p.id, providerId: p.providerId })),
        eventActorKey(ctx.user.id),
        ctx.scope.source,
      );
      cards.push({
        type: "property_comparison",
        intent: res.intent,
        querySummary: ctx.slots.explore.lastQuery,
        relaxedReason: res.relaxedReason,
        stayRange: res.stayRange,
        items: res.items,
        chips: res.chips,
      });
    }
    if (res.sourcesCard) cards.push(res.sourcesCard);

    // 给 LLM 的压缩事实账本（单套 <= 80 tokens，视频仅 ~20 tokens）
    return {
      result: {
        intent: res.intent,
        relaxedReason: res.relaxedReason,
        stayRange: res.stayRange,
        properties: res.items.map((p) => ({
          id: p.id,
          title: p.title,
          community: `${p.districtName}·${p.communityName}`,
          heating: p.hasCentralHeating,
          elevator: p.hasElevator,
          seaView: p.seaView,
          layout: `${p.layout}/${p.areaSqm}㎡`,
          salePrice: p.salePriceText,
          rentDailyFrom: p.rentDailyFromText,
          rentQuote: p.rentQuote
            ? {
                days: p.rentQuote.days,
                total: fmtPrice(p.rentQuote.estPriceCents),
                avgDaily: fmtPrice(p.rentQuote.avgDailyCents),
                discount: p.rentQuote.discountLabel,
              }
            : undefined,
          video: p.hasVideo
            ? { hasVideo: true, sec: p.videoDurationSec, note: p.primaryVideo?.caption?.slice(0, 40) }
            : { hasVideo: false },
        })),
        ragNotes: res.ragHits.slice(0, 2).map((h) => `${h.title}：${h.content.slice(0, 120)}`),
      },
      cards,
      facts: res.facts,
    };
  },
});

export const comparePropertiesTool = defineTool({
  name: "compareProperties",
  description: "针对用户指定的 2-3 套房源（缺省取当前对比集）做定向深度参数与实时报价对比",
  kind: "read",
  schema: z.object({
    propertyIds: z.array(z.string().min(1)).min(1).max(3).optional().describe("要对比的房源 ID 列表；缺省复用当前候选集"),
    intent: z.enum(["SALE", "RENT"]).optional().describe("对比维度：买卖或租房"),
    stayDays: z.number().int().min(2).max(180).optional().describe("租房对比天数"),
  }),
  async run(ctx: RentalCtx, args) {
    const ids = args.propertyIds?.length ? args.propertyIds : (ctx.slots.explore?.activePropertyIds ?? []);
    if (!ids.length) throw new ToolError("当前还没有候选房源，请先告诉我想找什么条件的房子");
    const intent: RentalIntent = args.intent ?? ctx.slots.explore?.mode ?? (ctx.scope.mode === "rent" ? "RENT" : "SALE");

    const res = await comparePropertiesByIds({
      propertyIds: ids,
      cityId: ctx.cityId,
      scopeProviderId: ctx.scope.providerId,
      intent,
      checkIn: ctx.slots.explore?.checkIn,
      checkOut: ctx.slots.explore?.checkOut,
      stayDays: args.stayDays ?? ctx.slots.explore?.stayDays,
    });
    if (!res.items.length) throw new ToolError("未找到可对比的有效房源");

    void recordPropertyCompare(
      res.items.map((p) => ({ propertyId: p.id, providerId: p.providerId })),
      eventActorKey(ctx.user.id),
      ctx.scope.source,
    );

    ctx.slots.explore = { ...ctx.slots.explore, mode: intent, activePropertyIds: res.items.map((i) => i.id) };
    return {
      result: {
        intent,
        properties: res.items.map((p) => ({
          id: p.id,
          title: p.title,
          community: p.communityName,
          heating: p.hasCentralHeating,
          elevator: p.hasElevator,
          seaView: p.seaView,
          salePrice: p.salePriceText,
          rentDailyFrom: p.rentDailyFromText,
          rentTotal: p.rentQuote ? fmtPrice(p.rentQuote.estPriceCents) : undefined,
          discount: p.rentQuote?.discountLabel,
          hasVideo: p.hasVideo,
          highlights: p.highlights,
        })),
      },
      cards: [{ type: "property_comparison" as const, intent, stayRange: res.stayRange, items: res.items }],
      facts: res.facts,
    };
  },
});

export const getPropertyDetailTool = defineTool({
  name: "getPropertyDetail",
  description: "查看单套房源的完整多图、实拍视频、设施、水电政策、买卖/租赁条款与小区详情",
  kind: "read",
  schema: z.object({
    propertyId: z.string().min(1).describe("房源 ID"),
  }),
  async run(ctx: RentalCtx, args) {
    const res = await getPropertyDetailById({
      propertyId: args.propertyId,
      cityId: ctx.cityId,
      scopeProviderId: ctx.scope.providerId,
    });
    if (!res) throw new ToolError("未找到该房源，请重新选择");

    void recordPropertyDetail(
      { propertyId: res.detail.id, providerId: res.detail.providerId },
      eventActorKey(ctx.user.id),
      ctx.scope.source,
    );

    return {
      result: {
        id: res.detail.id,
        title: res.detail.title,
        community: res.detail.communityName,
        layout: `${res.detail.layout} / ${res.detail.areaSqm}㎡`,
        heating: res.detail.hasCentralHeating,
        elevator: res.detail.hasElevator,
        salePrice: res.detail.salePriceText,
        rentDailyFrom: res.detail.rentDailyFromText,
        utilityNote: res.detail.rentUtilityNote,
        hasVideo: res.detail.hasVideo,
        videoHint: res.detail.hasVideo
          ? `含 ${res.detail.videoDurationSec ?? 45} 秒实拍视频，点击详情卡封面即可播放`
          : "暂无录播视频，可引导用户预约 30 分钟微信视频实时带看",
      },
      cards: [{ type: "property_detail" as const, property: res.detail }],
      suggestions: res.detail.hasVideo
        ? ["约实地看这套", "查空房算价"]
        : ["约微信视频带看", "查空房算价"],
      facts: res.facts,
    };
  },
});

export const checkViewingSlotsTool = defineTool({
  name: "checkViewingSlots",
  description: "查询某套房对应带看顾问未来 7 天可约看房时段，并自动检测该房当日是否有在住租客",
  kind: "read",
  schema: z.object({
    propertyId: z.string().min(1).describe("房源 ID"),
    intent: z.enum(["SALE", "RENT"]).optional().describe("看房意图：SALE 买房看房 / RENT 租前看房"),
    preferredMode: z.enum(["IN_PERSON", "VIDEO"]).optional().describe("偏好方式：IN_PERSON 实地 / VIDEO 微信视频"),
  }),
  async run(ctx: RentalCtx, args) {
    const found = await getPropertyDetailById({
      propertyId: args.propertyId,
      cityId: ctx.cityId,
      scopeProviderId: ctx.scope.providerId,
    });
    if (!found) throw new ToolError("未找到该房源");

    const intent: RentalIntent =
      args.intent ??
      (found.row.saleEnabled && !found.row.rentEnabled
        ? "SALE"
        : !found.row.saleEnabled && found.row.rentEnabled
          ? "RENT"
          : ctx.slots.explore?.mode ?? "SALE");

    const sched = await getViewingSchedule({
      propertyId: found.row.id,
      providerId: found.row.providerId,
      mode: args.preferredMode,
    });

    ctx.slots.orderDraft = {
      kind: "VIEWING",
      intent,
      propertyId: found.row.id,
      viewingMode: sched.defaultMode,
      guests: ctx.slots.orderDraft?.guests ?? ctx.slots.preferences?.guests ?? 1,
    };

    return {
      result: {
        propertyTitle: found.row.title,
        staffName: sched.staffName,
        defaultMode: sched.defaultMode,
        occupiedNotice: sched.occupiedNotice,
        // 完整返回未来 7 天（不再截断前 4 天 / 每天前 3 个时间点），并给出可约区间与不可约时间，避免模型把样本当成全部
        note:
          "以下为未来 7 天完整可约情况。freeRanges 是可约的「开始时间」区间（每 30 分钟一格，区间两端都可约），unavailableTimes 是网格内不可约的开始时间；" +
          "网格之外的时间（如营业结束前 45 分钟之后）不提供预约。不要逐个列举时间点，具体时间请用户在卡片上选择。",
        days: sched.schedule.map((d) => ({
          date: d.date,
          label: d.label,
          status: d.status,
          occupiedByTenant: d.occupiedByTenant,
          ...summarizeDaySlots(d.slots),
        })),
      },
      cards: [
        {
          type: "viewing_slot_picker" as const,
          propertyId: found.row.id,
          propertyTitle: found.row.title,
          communityName: found.row.community.name,
          intent,
          staffName: sched.staffName,
          defaultMode: sched.defaultMode,
          occupiedNotice: sched.occupiedNotice,
          schedule: sched.schedule,
        },
      ],
    };
  },
});

export const checkStayCalendarAndQuoteTool = defineTool({
  name: "checkStayCalendarAndQuote",
  description: "查询某套可租房源的真实空房月历（含线下锁档），并按天确定性计算逐档累加与阶梯折扣报价",
  kind: "read",
  schema: z.object({
    propertyId: z.string().min(1).describe("房源 ID"),
    checkIn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("入住日期 YYYY-MM-DD"),
    checkOut: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("退房日期 YYYY-MM-DD"),
    days: z.number().int().min(2).max(180).optional().describe("入住天数（未传 checkOut 时使用）"),
    guests: z.number().int().min(1).max(10).optional().describe("入住人数"),
  }),
  async run(ctx: RentalCtx, args) {
    const found = await getPropertyDetailById({
      propertyId: args.propertyId,
      cityId: ctx.cityId,
      scopeProviderId: ctx.scope.providerId,
    });
    if (!found || !found.row.rentEnabled) throw new ToolError("该房源暂未开放按天租房");
    const rentCfg = parseRentConfig(found.row.rentConfig);
    if (!rentCfg) throw new ToolError("该房源暂未配置租房价格方案");

    const today = todaySh();
    const checkIn = args.checkIn ?? ctx.slots.explore?.checkIn ?? addDays(today, 1);
    const defaultDays = Math.max(rentCfg.minStayDays, args.days ?? ctx.slots.explore?.stayDays ?? 7);
    const checkOut = args.checkOut ?? addIsoDays(checkIn, defaultDays);
    const guests = Math.min(found.row.maxGuests, Math.max(1, args.guests ?? ctx.slots.preferences?.guests ?? 2));

    const [{ calendar }, freeUnit] = await Promise.all([
      getPropertyStayCalendar(found.row.id, rentCfg, today, 45),
      findAvailableUnit(db, found.row.id, checkIn, checkOut, false),
    ]);

    let quote = undefined;
    let unavailableNote: string | undefined;
    try {
      quote = calculateStayQuote(rentCfg, checkIn, checkOut);
    } catch (err) {
      unavailableNote = err instanceof Error ? err.message : "日期不符合起住规则";
    }
    const available = Boolean(freeUnit) && Boolean(quote);
    if (!freeUnit && !unavailableNote) {
      unavailableNote = "所选日期段暂无连续空房，可在下方日历改选其他起止日期";
    }

    ctx.slots.orderDraft = {
      kind: "STAY",
      intent: "RENT",
      propertyId: found.row.id,
      checkIn,
      checkOut,
      guests,
    };

    return {
      result: {
        propertyTitle: found.row.title,
        checkIn,
        checkOut,
        available,
        unavailableNote,
        // 未来 45 天日历的完整摘要：按连续日期合并的「已满」区间（退房日不占用），模型只能据此描述其他日期的空房情况
        calendarWindow: {
          from: today,
          days: calendar.length,
          fullDateRanges: mergeFullDateRanges(calendar),
          note: "fullDateRanges 之外的日期均有空房；超出该窗口的日期无数据，不要臆测。",
        },
        quote: quote
          ? {
              days: quote.days,
              estPrice: fmtPrice(quote.estPriceCents),
              avgDaily: fmtPrice(quote.avgDailyCents),
              discount: quote.discountLabel,
              saved: quote.savedCents > 0 ? fmtPrice(quote.savedCents) : undefined,
              deposit: fmtPrice(quote.depositCents),
            }
          : undefined,
      },
      cards: [
        {
          type: "stay_calendar_quote" as const,
          propertyId: found.row.id,
          propertyTitle: found.row.title,
          communityName: found.row.community.name,
          minStayDays: rentCfg.minStayDays,
          maxGuests: found.row.maxGuests,
          guests,
          checkIn,
          checkOut,
          available,
          unavailableNote,
          quote,
          calendar,
        },
      ],
      facts: factsFromQuote(quote),
    };
  },
});

export const updateRentalStateTool = defineTool({
  name: "updateRentalState",
  description: "持久化三段分层工作记忆（preferences 长期偏好 / orderDraft 下单草稿）；换房或租转买时只改 orderDraft，绝不丢偏好",
  kind: "draft",
  schema: z.object({
    intent: z.enum(["SALE", "RENT"]).optional(),
    bedrooms: z.number().int().min(1).max(6).optional(),
    maxBudgetWan: z.number().positive().optional(),
    hasElevator: z.boolean().optional(),
    hasCentralHeating: z.boolean().optional(),
    seaView: z.boolean().optional(),
    hasVideo: z.boolean().optional(),
    guests: z.number().int().min(1).max(10).optional(),
    notes: z.string().max(120).optional(),
    propertyId: z.string().optional(),
    kind: z.enum(["VIEWING", "STAY"]).optional(),
    viewingMode: z.enum(["IN_PERSON", "VIDEO"]).optional(),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    time: z.string().regex(/^\d{2}:\d{2}$/).optional(),
    checkIn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    checkOut: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    remark: z.string().max(120).optional(),
    clearOrderDraft: z.boolean().optional().describe("换房或租转买时置 true，仅清空下单草稿并保留长期偏好"),
  }),
  async run(ctx: RentalCtx, args) {
    ctx.slots.preferences = {
      ...ctx.slots.preferences,
      ...(args.intent ? { intent: args.intent } : {}),
      ...(args.bedrooms ? { bedrooms: args.bedrooms } : {}),
      ...(args.maxBudgetWan ? { maxBudgetWan: args.maxBudgetWan } : {}),
      ...(args.hasElevator !== undefined ? { hasElevator: args.hasElevator } : {}),
      ...(args.hasCentralHeating !== undefined ? { hasCentralHeating: args.hasCentralHeating } : {}),
      ...(args.seaView !== undefined ? { seaView: args.seaView } : {}),
      ...(args.hasVideo !== undefined ? { hasVideo: args.hasVideo } : {}),
      ...(args.guests ? { guests: args.guests } : {}),
      ...(args.notes ? { notes: args.notes } : {}),
    };

    if (
      ctx.scope.providerId &&
      (args.intent ||
        args.bedrooms ||
        args.maxBudgetWan ||
        args.hasElevator !== undefined ||
        args.hasCentralHeating !== undefined ||
        args.seaView !== undefined ||
        args.hasVideo !== undefined ||
        args.guests)
    ) {
      void recordDemandUpdated(
        ctx.scope.providerId,
        eventActorKey(ctx.user.id),
        ctx.slots.preferences as Record<string, unknown>,
        ctx.scope.source,
      );
    }

    if (args.clearOrderDraft) {
      ctx.slots.orderDraft = {};
    } else if (
      args.propertyId ||
      args.kind ||
      args.viewingMode ||
      args.date ||
      args.time ||
      args.checkIn ||
      args.checkOut ||
      args.remark
    ) {
      ctx.slots.orderDraft = {
        ...ctx.slots.orderDraft,
        ...(args.propertyId ? { propertyId: args.propertyId } : {}),
        ...(args.kind ? { kind: args.kind } : {}),
        ...(args.intent ? { intent: args.intent } : {}),
        ...(args.viewingMode ? { viewingMode: args.viewingMode } : {}),
        ...(args.date ? { date: args.date } : {}),
        ...(args.time ? { time: args.time } : {}),
        ...(args.checkIn ? { checkIn: args.checkIn } : {}),
        ...(args.checkOut ? { checkOut: args.checkOut } : {}),
        ...(args.guests ? { guests: args.guests } : {}),
        ...(args.remark ? { remark: args.remark } : {}),
      };
    }

    return { result: { saved: true, preferences: ctx.slots.preferences, orderDraft: ctx.slots.orderDraft } };
  },
});

export const preparePropertyOrderTool = defineTool({
  name: "preparePropertyOrder",
  description: "终态复核看房时段或租房空档，签发 15 分钟有效签名确认卡（不会直接下单，需用户点确认提交）",
  kind: "propose",
  schema: z.object({
    kind: z.enum(["VIEWING", "STAY"]).describe("VIEWING=预约看房，STAY=按天租房订档"),
    propertyId: z.string().min(1).describe("目标房源 ID"),
    intent: z.enum(["SALE", "RENT"]).optional().describe("意图：SALE 买房 / RENT 租房"),
    viewingMode: z.enum(["IN_PERSON", "VIDEO"]).optional().describe("看房方式（VIEWING 必填）"),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("看房日期 YYYY-MM-DD"),
    time: z.string().regex(/^\d{2}:\d{2}$/).optional().describe("看房时间 HH:mm"),
    checkIn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("入住日期 YYYY-MM-DD（STAY 必填）"),
    checkOut: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("退房日期 YYYY-MM-DD（STAY 必填）"),
    guests: z.number().int().min(1).max(10).optional().describe("人数"),
    remark: z.string().max(120).optional().describe("备注"),
  }),
  async run(ctx: RentalCtx, args) {
    if (args.kind === "VIEWING") {
      const date = args.date ?? ctx.slots.orderDraft?.date;
      const time = args.time ?? ctx.slots.orderDraft?.time;
      if (!date || !time) throw new ToolError("请先确定看房日期和具体时间（如明天 10:00）");
      const mode = args.viewingMode ?? ctx.slots.orderDraft?.viewingMode ?? "IN_PERSON";
      const intent: RentalIntent = args.intent ?? ctx.slots.orderDraft?.intent ?? "SALE";
      const { card, facts } = await proposeViewingOrder({
        userId: ctx.user.id,
        scopeKey: ctx.scope.scopeKey,
        scopeProviderId: ctx.scope.providerId,
        propertyId: args.propertyId,
        intent,
        viewingMode: mode,
        date,
        time,
        guests: args.guests ?? ctx.slots.orderDraft?.guests ?? 1,
        remark: args.remark ?? ctx.slots.orderDraft?.remark,
      });
      return { result: { proposed: true, kind: "VIEWING", schedule: card.summary.scheduleText }, cards: [card], facts };
    }

    const checkIn = args.checkIn ?? ctx.slots.orderDraft?.checkIn;
    const checkOut = args.checkOut ?? ctx.slots.orderDraft?.checkOut;
    if (!checkIn || !checkOut) throw new ToolError("请先确定入住和退房日期");
    const { card, facts } = await proposeStayOrder({
      userId: ctx.user.id,
      scopeKey: ctx.scope.scopeKey,
      scopeProviderId: ctx.scope.providerId,
      propertyId: args.propertyId,
      checkIn,
      checkOut,
      guests: args.guests ?? ctx.slots.orderDraft?.guests ?? 2,
      remark: args.remark ?? ctx.slots.orderDraft?.remark,
    });
    return {
      result: { proposed: true, kind: "STAY", schedule: card.summary.scheduleText, priceText: card.summary.priceText },
      cards: [card],
      facts,
    };
  },
});

export const getMyPropertyOrdersTool = defineTool({
  name: "getMyPropertyOrders",
  description: "查询当前用户进行中与最近的看房预约和按天租房意向单",
  kind: "read",
  schema: z.object({}),
  async run(ctx: RentalCtx) {
    const rows = await db.propertyOrder.findMany({
      where: {
        userId: ctx.user.id,
        ...(ctx.scope.providerId ? { providerId: ctx.scope.providerId } : {}),
      },
      include: orderFullInclude,
      orderBy: { createdAt: "desc" },
      take: 3,
    });
    if (!rows.length) {
      return {
        result: { count: 0, note: "暂无看房或租房意向单" },
        suggestions: ["对比热销好房", "按天/月租房推荐"],
      };
    }
    const views = rows.map((r) => toRentalOrderView(r));
    return {
      result: {
        count: views.length,
        orders: views.map((v) => ({ orderNo: v.orderNo, status: v.statusText, property: v.propertyTitle, schedule: v.scheduleText })),
      },
      cards: views.map((order) => ({ type: "rental_order_status" as const, order })),
    };
  },
});

export const updateMyPropertyOrderRemarkTool = defineTool({
  name: "updateMyPropertyOrderRemark",
  description:
    "修改或补充用户已提交（待确认/已确认）的看房预约或租房意向单备注，直接落库保存并通知商户。用户对已提交订单补充备注时必须调用本工具，绝不要重发新的预约确认卡。",
  kind: "propose",
  schema: z.object({
    remark: z.string().trim().min(1).max(120).describe("新的完整备注内容（1–120 字）"),
    orderNo: z.string().trim().max(32).optional().describe("订单号（如 RV261223GL5Q）；未指定时默认更新最近一笔待处理订单"),
  }),
  async run(ctx: RentalCtx, args) {
    const { order } = await updateMyPropertyOrderRemark({
      userId: ctx.user.id,
      providerId: ctx.scope.providerId,
      orderNo: args.orderNo,
      remark: args.remark,
    });
    return {
      result: {
        updated: true,
        orderNo: order.orderNo,
        status: order.statusText,
        remark: order.remark,
      },
      cards: [{ type: "rental_order_status" as const, order }],
    };
  },
});

export const estimatePurchaseCostTool = defineTool({
  name: "estimatePurchaseCost",
  description:
    "确定性粗算二手房首付、等额本息参考月供、总利息与契税估算（用户询问首付/月供/税费/贷款时必须调用，严禁自行心算）",
  kind: "read",
  schema: z.object({
    listPriceWan: z.number().positive().max(20000).describe("房屋总价（万元）"),
    areaSqm: z.number().positive().max(2000).optional().describe("建筑面积（㎡），用于判定契税档位"),
    firstHome: z.boolean().optional().describe("是否首套（默认 true）"),
    loanType: z.enum(["COMMERCIAL", "PROVIDENT", "MIXED", "CASH"]).optional().describe("贷款方式，默认 COMMERCIAL"),
    downPaymentPct: z.number().min(15).max(90).optional().describe("首付比例 %（首套默认 20，二套默认 25）"),
    loanYears: z.number().int().min(1).max(30).optional().describe("贷款年限（默认 20）"),
    annualRatePct: z.number().min(0.1).max(10).optional().describe("年化利率 %（商贷默认 3.2，公积金 2.85）"),
    propertyTitle: z.string().max(80).optional().describe("关联房源标题（可选）"),
  }),
  async run(_ctx: RentalCtx, args) {
    const quote = estimatePurchaseCost({
      listPriceWan: args.listPriceWan,
      areaSqm: args.areaSqm,
      firstHome: args.firstHome,
      loanType: args.loanType,
      downPaymentPct: args.downPaymentPct,
      loanYears: args.loanYears,
      annualRatePct: args.annualRatePct,
    });
    return {
      result: {
        listPriceWan: quote.listPriceWan,
        downPayment: `${quote.downPaymentWan}万（${quote.downPaymentPct}%）`,
        loanPrincipalWan: quote.loanPrincipalWan,
        monthlyPaymentYuan: quote.monthlyPaymentYuan,
        deedTaxYuan: quote.deedTaxYuan,
        cashNeededWan: quote.cashNeededWan,
        disclaimer: quote.disclaimer,
      },
      cards: [{ type: "purchase_cost_quote" as const, propertyTitle: args.propertyTitle, quote }],
      facts: factsFromPurchaseCost(quote),
    };
  },
});

export const handoffToAdvisorTool = defineTool({
  name: "handoffToAdvisor",
  description:
    "敏感问题或议价/合同/特殊贷款/加微信/转人工需求时，弹出专属顾问联系卡（一键拨号 + 一键复制微信号）",
  kind: "read",
  schema: z.object({
    reason: z.string().max(120).optional().describe("转人工说明（如：底部议价空间/最新利率与税费以顾问核实为准）"),
    propertyId: z.string().optional().describe("聚合态下可选传入房源 ID 以展示对应商户顾问"),
  }),
  async run(ctx: RentalCtx, args) {
    let providerName = ctx.provider?.name ?? "";
    let phone = ctx.provider?.phone ?? undefined;
    let wechatId = ctx.provider?.wechatId ?? undefined;
    let activeStaffNames = ctx.provider?.activeStaffNames;

    if (!ctx.provider && args.propertyId) {
      const prop = await db.property.findFirst({
        where: { id: args.propertyId, active: true, cityId: ctx.cityId },
        select: {
          provider: {
            select: {
              name: true,
              phone: true,
              wechatId: true,
              viewingStaff: {
                where: { active: true },
                orderBy: [{ createdAt: "asc" }, { id: "asc" }],
                select: { name: true },
              },
            },
          },
        },
      });
      if (prop) {
        providerName = prop.provider.name;
        phone = prop.provider.phone ?? undefined;
        wechatId = prop.provider.wechatId ?? undefined;
        activeStaffNames = prop.provider.viewingStaff.map((s) => s.name);
      }
    }

    if (!providerName) {
      return {
        result: { handedOff: false, note: "当前未锁定具体门店，请先选择一套房源再联系对应顾问或预约看房。" },
        suggestions: ["对比热销好房", "我的看房/租房单"],
      };
    }

    const reason =
      args.reason?.trim() || "涉及具体议价空间、最新税费/贷款政策或合同细节，建议直接与本店顾问确认。";
    return {
      result: {
        handedOff: true,
        providerName,
        hasPhone: Boolean(phone),
        hasWechat: Boolean(wechatId),
      },
      cards: [{ type: "advisor_contact" as const, providerName, phone, wechatId, reason, activeStaffNames }],
    };
  },
});

export const rentalTools: readonly ToolDef<RentalCtx, Card>[] = [
  searchGeoKnowledgeTool,
  discoverPropertiesTool,
  comparePropertiesTool,
  getPropertyDetailTool,
  checkViewingSlotsTool,
  checkStayCalendarAndQuoteTool,
  estimatePurchaseCostTool,
  handoffToAdvisorTool,
  updateRentalStateTool,
  preparePropertyOrderTool,
  getMyPropertyOrdersTool,
  updateMyPropertyOrderRemarkTool,
];
