import { db } from "@/core/db";
import { ToolError } from "@/core/agent/tool";
import type { TurnWriter } from "@/core/scene";
import type { RentalAction, RentalIntent, RentalMessageCard as Card } from "./cards";
import { summarizeSelectedComparison } from "./domain/compare-summary";
import { getRentalCityProfile } from "./domain/city-profile";
import { buildCommunityGuide } from "./domain/community";
import { orderFullInclude, toRentalOrderView } from "./domain/order";
import type { RentalCtx } from "./prompt";
import {
  checkStayCalendarAndQuoteTool,
  checkViewingSlotsTool,
  comparePropertiesTool,
  discoverPropertiesTool,
  getMyPropertyOrdersTool,
  getPropertyDetailTool,
  preparePropertyOrderTool,
  searchGeoKnowledgeTool,
  updateMyPropertyOrderRemarkTool,
} from "./tools";

/** 确定性 0-Token 通道：处理卡片按钮、微调胶囊、时段/日历选择等全部结构化动作 */
export async function runRentalAction(ctx: RentalCtx, action: RentalAction, out: TurnWriter<Card>): Promise<void> {
  if (action.type === "quick") {
    if (action.name === "my_orders") {
      const res = await getMyPropertyOrdersTool.execute(ctx, {});
      out.apply(res);
      out.say(res.cards?.length ? "这是您最近的看房与租房意向单：" : "您目前还没有看房或租房意向单，想先对比几套好房吗？");
      return;
    }
    const intent: RentalIntent =
      action.name === "compare_buy"
        ? "SALE"
        : action.name === "compare_rent" || action.name === "compare_winter"
          ? "RENT"
          : ctx.scope.mode === "rent"
            ? "RENT"
            : "SALE";
    const res = await discoverPropertiesTool.execute(
      ctx,
      {
        intent,
        ...(action.name === "compare_winter"
          ? { geoQuery: "冬季集中供暖 买菜早市 医院", listingQuery: "电梯 供暖 过冬", hasCentralHeating: true, stayDays: 30 }
          : action.name === "compare_buy"
            ? { geoQuery: "一线海景 供暖 商圈", listingQuery: "海景 电梯 精装" }
            : action.name === "compare_rent"
              ? { listingQuery: "拎包入住 电梯", stayDays: 7 }
              : { listingQuery: "实拍视频", hasVideo: true, stayDays: intent === "RENT" ? 7 : undefined }),
      },
      { status: (m) => out.status?.(m), skipEmbed: true },
    );
    out.apply(res);
    out.say(
      action.name === "compare_winter"
        ? "为您挑选冬季供暖口碑最好的几套房源，已按 30 天月租折后价算好，点击封面可看实拍视频："
        : action.name === "compare_buy"
          ? "为您横向对比了热销的在售房源，可直接点详情或预约实地/视频看房："
          : action.name === "video_only"
            ? "以下房源均附带真实走拍视频，点击封面角标即可播放："
            : "为您精选了可按天/月灵活预订的旅居房源，点下方胶囊可一键切换天数或看海条件：",
    );
    return;
  }

  if (action.type === "refine_discover") {
    const intent: RentalIntent =
      action.intent ?? ctx.slots.explore?.mode ?? (ctx.scope.mode === "rent" ? "RENT" : "SALE");
    const res = await discoverPropertiesTool.execute(
      ctx,
      {
        intent,
        listingQuery: ctx.slots.explore?.lastQuery,
        stayDays: intent === "RENT" ? (action.stayDays ?? ctx.slots.explore?.stayDays ?? 7) : undefined,
        hasVideo: action.hasVideo,
        seaView: action.seaView,
        hasCentralHeating: action.hasCentralHeating,
        bedrooms: action.bedrooms,
      },
      { status: (m) => out.status?.(m), skipEmbed: true },
    );
    out.apply(res);
    out.say(
      intent === "SALE"
        ? "已为您切换为在售买房对比方案："
        : `已按新条件为您实时重算对比${action.stayDays ? `（${action.stayDays} 天阶梯价）` : ""}：`,
    );
    return;
  }

  if (action.type === "view_property") {
    const res = await getPropertyDetailTool.execute(ctx, { propertyId: action.propertyId });
    out.apply(res);
    const info = res.result as { hasVideo?: boolean };
    out.say(
      info.hasVideo
        ? "这是这套房的完整图文与实拍视频，点击封面可直接播放，满意随时约看房或查空房算价："
        : "这是这套房的详细档案。该房暂无录播视频，您可直接点击下方预约 30 分钟微信视频实时带看：",
    );
    return;
  }

  if (action.type === "compare_properties") {
    if (action.summarize) {
      const intent: RentalIntent =
        action.intent ?? ctx.slots.explore?.mode ?? (ctx.scope.mode === "rent" ? "RENT" : "SALE");
      let pushedCards: Card[] = [];
      const res = await summarizeSelectedComparison({
        propertyIds: action.propertyIds,
        cityId: ctx.cityId,
        scopeProviderId: ctx.scope.providerId,
        intent,
        checkIn: ctx.slots.explore?.checkIn,
        checkOut: ctx.slots.explore?.checkOut,
        stayDays: action.stayDays ?? ctx.slots.explore?.stayDays,
        preferences: ctx.slots.preferences,
        userId: ctx.user.id,
        ip: out.clientIp,
        onStatus: (m) => out.status?.(m),
        onAggregated: ({ items, stayRange, sourcesCard }) => {
          const cards: Card[] = [{ type: "property_comparison", intent, stayRange, items }];
          if (sourcesCard) cards.push(sourcesCard);
          pushedCards = cards;
          out.apply({ result: "ok", cards });
        },
        onReset: () => {
          out.reset?.();
          if (pushedCards.length) {
            out.apply({ result: "ok", cards: pushedCards });
          }
        },
        onDelta: (chunk) => out.say(chunk),
      });
      if (res.items.length) {
        ctx.slots.explore = {
          ...ctx.slots.explore,
          mode: intent,
          activePropertyIds: res.items.map((i) => i.id),
          activeCommunityIds: [...new Set(res.items.map((i) => i.communityId))],
        };
      }
      out.turn.traceMeta = res.traceMeta;
      return;
    }
    const res = await comparePropertiesTool.execute(ctx, {
      propertyIds: action.propertyIds,
      intent: action.intent,
      stayDays: action.stayDays,
    });
    out.apply(res);
    out.say("已为您整理所选房源的横向参数与实时价格对比：");
    return;
  }

  if (action.type === "open_viewing_picker") {
    const res = await checkViewingSlotsTool.execute(ctx, {
      propertyId: action.propertyId,
      intent: action.intent,
      preferredMode: action.preferredMode,
    });
    out.apply(res);
    out.say("请选择方便的看房方式与时段，选好后即可生成确认单：");
    return;
  }

  if (action.type === "pick_viewing_slot") {
    try {
      const res = await preparePropertyOrderTool.execute(ctx, {
        kind: "VIEWING",
        propertyId: action.propertyId,
        intent: action.intent,
        viewingMode: action.viewingMode,
        date: action.date,
        time: action.time,
        guests: action.guests ?? 1,
      });
      out.apply(res);
      out.say("已为您锁好时段草稿，请核对下方信息并点击【确认提交】完成预约：");
    } catch (err) {
      if (!(err instanceof ToolError)) throw err;
      // 时段刚被占用 / 太接近当前时间等：说明原因并重新下发最新可约时段，用户可直接再选
      const refreshed = await checkViewingSlotsTool.execute(ctx, {
        propertyId: action.propertyId,
        intent: action.intent,
        preferredMode: action.viewingMode,
      });
      out.apply(refreshed);
      out.say(`这个时段暂时无法预约：${err.message}。已为您刷新可约时段，请重新选择：`);
    }
    return;
  }

  if (action.type === "open_stay_calendar") {
    const res = await checkStayCalendarAndQuoteTool.execute(ctx, {
      propertyId: action.propertyId,
      checkIn: action.checkIn,
      checkOut: action.checkOut,
      days: action.days,
      guests: action.guests,
    });
    out.apply(res);
    out.say("已为您查询实时空房并算好阶梯折扣价，可调整入住天数后直接生成意向单：");
    return;
  }

  if (action.type === "pick_stay_dates") {
    const res = await preparePropertyOrderTool.execute(ctx, {
      kind: "STAY",
      propertyId: action.propertyId,
      intent: "RENT",
      checkIn: action.checkIn,
      checkOut: action.checkOut,
      guests: action.guests ?? 2,
    });
    out.apply(res);
    out.say("已为您核算精确租期总价并校验空档，请核对下方确认卡后提交意向单：");
    return;
  }

  if (action.type === "show_order") {
    const row = await db.propertyOrder.findFirst({
      where: {
        id: action.orderId,
        userId: ctx.user.id,
        ...(ctx.scope.providerId ? { providerId: ctx.scope.providerId } : {}),
      },
      include: orderFullInclude,
    });
    if (!row) {
      out.say("未找到对应的意向单。");
      return;
    }
    out.apply({ result: "ok", cards: [{ type: "rental_order_status", order: toRentalOrderView(row) }] });
    out.say("这是该意向单的最新状态：");
    return;
  }

  if (action.type === "community_guide") {
    const guide = await buildCommunityGuide({ cityId: ctx.cityId, communityId: action.communityId });
    if (guide.sourcesCard) {
      out.apply({ result: "ok", cards: [guide.sourcesCard] });
    }
    out.say(guide.text);
    const cp = getRentalCityProfile(ctx.cityId);
    out.suggest([cp.quickLabels.compare_buy, cp.quickLabels.compare_rent]);
  }
}

/** 判断用户输入是否为纯「查当前商家信息 / 电话 / 房产顾问 / AI 身份」的直出问题 */
export function isMerchantInfoQuery(text: string): boolean {
  const t = text.trim();
  if (!t || t.length > 32) return false;
  // 包含找房、对比、价格或预约动作时交由正常对话/工具处理，避免误拦截
  if (/买|租|推荐|对比|价格|多少钱|几居|户型|海景|供暖|看房|预约|视频看|算价|空房|我的/.test(t)) {
    return false;
  }
  if (/^(ai|你是谁|谁是\s*ai|人工|真人|客服)$/i.test(t)) return true;
  return /商家|商户|门店|店铺|店名|电话|手机|联系方式|怎么联系|顾问|经纪人|数字分身/.test(t);
}

/** 确定性输出当前私域商户的登记名称、电话与有效带看顾问名单（按创建时间升序，严禁编造或跨商户读取） */
async function replyMerchantInfo(ctx: RentalCtx, out: TurnWriter<Card>): Promise<void> {
  const provider = ctx.provider;
  if (!provider) return;

  const activeStaff = await db.viewingStaff.findMany({
    where: { providerId: provider.id, active: true },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { name: true },
  });
  const phoneText = provider.phone?.trim() || "暂未登记";
  const staffText = activeStaff.length ? activeStaff.map((s) => s.name).join("、") : "暂未配置有效顾问";

  out.say(`商家名称：${provider.name}\n商家电话：${phoneText}\n房产顾问：${staffText}`);
  const cp = getRentalCityProfile(ctx.cityId);
  out.suggest([cp.quickLabels.compare_buy, cp.quickLabels.compare_rent, cp.quickLabels.my_orders]);
}

/** 解析高置信度的「加备注 / 改备注」直出指令，避免 LLM 漏调工具或幻觉回复 */
export function parseRemarkFastPath(text: string): { orderNo?: string; remark: string } | null {
  const t = text.trim();
  if (!t || t.length > 160) return null;
  const m =
    /^(?:给|把)?\s*(?:#?([A-Za-z]{2}\d{6}[A-Za-z0-9]{4}))?\s*(?:加|添|添加|补|补充|修?改|更新|换)?备注\s*[:：,，\s]\s*(.+)$/.exec(t) ??
    /^(?:给|把)\s*#?([A-Za-z]{2}\d{6}[A-Za-z0-9]{4})\s*(?:加|添|添加|补|补充|修?改|更新|换)?备注\s*[:：,，\s]\s*(.+)$/.exec(t);
  if (!m) return null;
  const orderNo = m[1]?.trim().toUpperCase() || undefined;
  const remark = m[2]?.trim();
  if (!remark || remark.length > 120) return null;
  return { orderNo, remark };
}

/** 0-Token 高置信度快捷短语直出（命中则完全不调用大模型） */
export async function tryRentalFastPath(ctx: RentalCtx, text: string, out: TurnWriter<Card>): Promise<boolean> {
  const t = text.trim();
  const remarkReq = parseRemarkFastPath(t);
  if (remarkReq) {
    try {
      const res = await updateMyPropertyOrderRemarkTool.execute(ctx, remarkReq);
      out.apply(res);
      const data = res.result as { orderNo: string; remark: string };
      out.say(`已为您在预约单 #${data.orderNo} 中更新备注：“${data.remark}”，顾问已同步收到通知。`);
    } catch (err) {
      if (!(err instanceof ToolError)) throw err;
      out.say(err.message);
    }
    return true;
  }
  if (ctx.provider && isMerchantInfoQuery(t)) {
    await replyMerchantInfo(ctx, out);
    return true;
  }
  if (t === "我的看房/租房单" || t === "我的预约" || t === "查看我的预约") {
    await runRentalAction(ctx, { type: "quick", name: "my_orders" }, out);
    return true;
  }
  if (t === "对比过冬供暖好房" || t === "对比舒适长住好房") {
    await runRentalAction(ctx, { type: "quick", name: "compare_winter" }, out);
    return true;
  }
  if (t === "对比热销海景房" || t === "对比热销好房" || t === "对比其他好房") {
    await runRentalAction(ctx, { type: "quick", name: "compare_buy" }, out);
    return true;
  }
  if (t === "按天/月租房推荐") {
    await runRentalAction(ctx, { type: "quick", name: "compare_rent" }, out);
    return true;
  }
  if (t === "只看有实拍视频") {
    await runRentalAction(ctx, { type: "quick", name: "video_only" }, out);
    return true;
  }
  return false;
}

/** 从中文口语中提取常见天数（如 60天 / 俩月 / 一个月 / 一周） */
function extractStayDays(text: string): number | undefined {
  const mDays = /(\d{1,3})\s*[天晚日]/.exec(text);
  if (mDays) return Math.min(180, Math.max(2, Number(mDays[1])));
  if (/三个月|一季|季租/.test(text)) return 90;
  if (/俩月|两个月|2个月/.test(text)) return 60;
  if (/一个月|1个月|月租|整月/.test(text)) return 30;
  if (/两周|半个月/.test(text)) return 14;
  if (/一周|一星期|周租/.test(text)) return 7;
  return undefined;
}

function extractBedrooms(text: string): number | undefined {
  if (/三居|三室|3居|3室/.test(text)) return 3;
  if (/两居|二居|两室|2居|2室/.test(text)) return 2;
  if (/一居|一室|1居|1室/.test(text)) return 1;
  return undefined;
}

/** 增强规则降级引擎（mock 模式 / 配额熔断 / LLM 超时兜底）：依然完整跑通 RAG、找房对比、看房与算价 */
export async function runRentalFallback(ctx: RentalCtx, text: string, out: TurnWriter<Card>): Promise<void> {
  const t = text.trim();

  // 0. 私域态查询商家名称/电话/房产顾问
  if (ctx.provider && isMerchantInfoQuery(t)) {
    await replyMerchantInfo(ctx, out);
    return;
  }

  // 1. 查看我的意向单
  if (/我的(订单|预约|看房|租房|意向)/.test(t)) {
    await runRentalAction(ctx, { type: "quick", name: "my_orders" }, out);
    return;
  }

  // 2. 针对当前房源快速转看房或算价
  const activeId = ctx.slots.orderDraft?.propertyId ?? ctx.slots.explore?.activePropertyIds?.[0];
  if (activeId && /看房|带看|视频看/.test(t) && !/对比|推荐|哪/.test(t)) {
    await runRentalAction(
      ctx,
      {
        type: "open_viewing_picker",
        propertyId: activeId,
        preferredMode: /视频/.test(t) ? "VIDEO" : undefined,
      },
      out,
    );
    return;
  }
  if (activeId && /算价|多少钱|空房|日历|按天租/.test(t) && !/对比|推荐|几套/.test(t)) {
    await runRentalAction(
      ctx,
      { type: "open_stay_calendar", propertyId: activeId, days: extractStayDays(t) ?? 7 },
      out,
    );
    return;
  }

  // 3. 纯片区/配套咨询（未提及找房/对比/买/租具体户型）
  const asksInfoOnly = /供暖|早市|买菜|医院|气候|交通|怎么样|攻略|避坑/.test(t) && !/房源|对比|推荐|几套|居|租|买|多少钱/.test(t);
  if (asksInfoOnly) {
    const res = await searchGeoKnowledgeTool.execute(ctx, { query: t }, { status: (m) => out.status?.(m), skipEmbed: true });
    out.apply(res);
    const data = res.result as { grounded: boolean; hits?: { title: string; excerpt: string }[] };
    const cp = getRentalCityProfile(ctx.cityId);
    if (data.grounded && data.hits?.length) {
      out.say(`为您查到相关资料：${data.hits[0].excerpt}`);
      out.suggest([cp.quickLabels.compare_buy, cp.quickLabels.compare_rent]);
    } else {
      out.say("目前知识库暂无这项核实资料，建议换个片区或小区问题试试，也可以直接让我帮您对比房源。");
      out.suggest([cp.quickLabels.compare_buy, cp.quickLabels.video_only]);
    }
    return;
  }

  // 4. 默认走复合发现与横向对比引擎
  const isBuy = /买房|二手房|总价|产权|出售|在售|购买/.test(t) && !/先租|短住|月租|按天/.test(t);
  const intent: RentalIntent = isBuy ? "SALE" : /租|住|过冬|度假|短住|月租|周租/.test(t) ? "RENT" : ctx.scope.mode === "rent" ? "RENT" : "SALE";
  const stayDays = intent === "RENT" ? (extractStayDays(t) ?? (/过冬/.test(t) ? 60 : 7)) : undefined;

  const res = await discoverPropertiesTool.execute(
    ctx,
    {
      intent,
      geoQuery: /供暖|过冬|早市|买菜|医院|西区|中区|东区|海景|小区/.test(t) ? t : undefined,
      listingQuery: t,
      bedrooms: extractBedrooms(t),
      hasElevator: /电梯|老人|父母/.test(t) ? true : undefined,
      hasCentralHeating: /供暖|暖气|过冬/.test(t) ? true : undefined,
      seaView: /海景|看海/.test(t) ? true : undefined,
      hasVideo: /视频|实拍/.test(t) ? true : undefined,
      stayDays,
    },
    { status: (m) => out.status?.(m), skipEmbed: true },
  );
  out.apply(res);

  const count = (res.result as { properties?: unknown[] }).properties?.length ?? 0;
  if (count > 0) {
    out.say(
      intent === "SALE"
        ? `已根据您的需求筛出 ${count} 套在售房源横向对比，可点详情看实拍或直接约顾问看房：`
        : `已结合片区资料与实时空档，为您筛出 ${count} 套可住房源并算好${stayDays ? ` ${stayDays} 天` : ""}折扣价：`,
    );
  } else {
    const cp = getRentalCityProfile(ctx.cityId);
    out.say("暂时没有找到完全匹配的房源，您可以放宽条件或点下方快捷入口看看热门推荐。");
    out.suggest([cp.quickLabels.compare_buy, cp.quickLabels.compare_rent, cp.quickLabels.video_only]);
  }
}
