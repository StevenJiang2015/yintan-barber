import { z } from "zod";
import { formatCommonCardNote, isCommonCard, type CommonCard } from "@/core/cards";

// 买卖看房与按天租房场景共享契约（客户端安全，严禁引入数据库或 Node 专属模块）。

export const RENTAL_SCENE_ID = "rental";

export type RentalIntent = "SALE" | "RENT";
export type RentalOrderKind = "VIEWING" | "STAY";
export type RentalViewingMode = "IN_PERSON" | "VIDEO";
export type RentalOrderStatus =
  | "PENDING"
  | "CONFIRMED"
  | "CHECKED_IN"
  | "COMPLETED"
  | "REJECTED"
  | "EXPIRED"
  | "CANCELLED";

export type RentalMediaItem = {
  id: string;
  type: "IMAGE" | "VIDEO";
  roomTag: string;
  /** 列表与卡片一律只渲染缩略封面图 */
  posterUrl: string;
  /** 图片为大图地址；视频恒为 null（播放时按次向 /api/rental/media/[id]/play 申请短时效签名地址） */
  url: string | null;
  durationSec?: number;
  caption?: string;
};

export type StayPriceSegment = {
  label: string;
  days: number;
  dailyCents: number;
  subtotalCents: number;
};

export type StayQuoteView = {
  checkIn: string;
  checkOut: string;
  days: number;
  subtotalCents: number;
  discountRate: number;
  discountLabel?: string;
  estPriceCents: number;
  avgDailyCents: number;
  savedCents: number;
  depositCents: number;
  utilityNote: string;
  segments: StayPriceSegment[];
};

export type PropertySummary = {
  id: string;
  providerId: string;
  providerName: string;
  cityId: string;
  districtName: string;
  communityId: string;
  communityName: string;
  hasCentralHeating: boolean;
  beachDistanceM: number;
  title: string;
  subtitle: string;
  layout: string;
  bedrooms: number;
  areaSqm: number;
  floorInfo: string;
  hasElevator: boolean;
  orientation: string;
  seaView: boolean;
  maxGuests: number;
  highlights: string[];
  coverUrl: string;
  hasVideo: boolean;
  videoDurationSec?: number;
  primaryVideo?: RentalMediaItem;
  saleEnabled: boolean;
  salePriceText?: string;
  saleListPriceWan?: number;
  saleUnitPriceText?: string;
  rentEnabled: boolean;
  rentDailyFromText?: string;
  rentQuote?: StayQuoteView;
  matchReason?: string;
};

export type PropertyDetailView = PropertySummary & {
  amenities: string[];
  description: string;
  communityTags: string[];
  elevatorNote: string;
  buildYear?: number | null;
  communityAddress: string;
  communityLat: number;
  communityLng: number;
  sameCommunityCount: number;
  saleRights?: string;
  saleTaxNote?: string;
  rentMinStayDays?: number;
  rentDepositText?: string;
  rentUtilityNote?: string;
  rentDiscountLabels?: string[];
  media: RentalMediaItem[];
  unitCount: number;
};

export type ViewingDaySchedule = {
  date: string; // YYYY-MM-DD
  label: string; // 今天 / 明天 / 周X
  shortDate: string; // MM/DD
  occupiedByTenant: boolean;
  status: "可约" | "紧张" | "已满";
  slots: { time: string; available: boolean }[];
};

export type StayCalendarDay = {
  date: string; // YYYY-MM-DD
  dayNum: number;
  shortDate: string;
  availableUnits: number;
  dailyCents: number;
};

export type OrderAiBriefing = {
  tags: string[];
  summary: string;
  opener: string;
  comparedTitles?: string[];
  source: "llm" | "rule";
  generatedAt: string;
};

export type RentalOrderView = {
  id: string;
  orderNo: string;
  kind: RentalOrderKind;
  intent: RentalIntent;
  status: RentalOrderStatus;
  statusText: string;
  propertyId: string;
  propertyTitle: string;
  communityName: string;
  coverUrl: string;
  providerId: string;
  providerName: string;
  providerPhone?: string;
  viewingMode?: RentalViewingMode;
  staffName?: string;
  scheduleText: string;
  guests: number;
  estPriceText?: string;
  remark?: string;
  rejectReason?: string;
  canCancel: boolean;
  communityAddress?: string;
  communityLat?: number;
  communityLng?: number;
  canNavigate: boolean;
  /** 以下字段仅在商户视角下发（严禁直接下发明文客户手机号或 AI 跟进简报给 C 端） */
  customerPhoneMasked?: string;
  hasCustomerPhone?: boolean;
  unitLabel?: string;
  aiBriefing?: OrderAiBriefing;
};

export type RentalComparisonChip = {
  label: string;
  action: RentalAction;
};

export type RentalCard =
  | {
      type: "property_comparison";
      intent: RentalIntent;
      querySummary?: string;
      relaxedReason?: string;
      stayRange?: { checkIn: string; checkOut: string; days: number };
      items: PropertySummary[];
      chips?: RentalComparisonChip[];
    }
  | {
      type: "property_detail";
      property: PropertyDetailView;
    }
  | {
      type: "viewing_slot_picker";
      propertyId: string;
      propertyTitle: string;
      communityName: string;
      intent: RentalIntent;
      staffName: string;
      defaultMode: RentalViewingMode;
      occupiedNotice?: string;
      schedule: ViewingDaySchedule[];
    }
  | {
      type: "stay_calendar_quote";
      propertyId: string;
      propertyTitle: string;
      communityName: string;
      minStayDays: number;
      maxGuests: number;
      guests: number;
      checkIn: string;
      checkOut: string;
      available: boolean;
      unavailableNote?: string;
      quote?: StayQuoteView;
      calendar: StayCalendarDay[];
    }
  | {
      type: "rental_confirm";
      token: string;
      expiresAt: string;
      kind: RentalOrderKind;
      intent: RentalIntent;
      summary: {
        propertyTitle: string;
        communityName: string;
        providerName: string;
        scheduleText: string;
        modeText?: string;
        guests: number;
        priceText?: string;
        priceDetail?: string;
        depositText?: string;
        utilityNote?: string;
        remark?: string;
      };
    }
  | {
      type: "rental_order_status";
      order: RentalOrderView;
    }
  | {
      type: "purchase_cost_quote";
      propertyTitle?: string;
      quote: import("./domain/purchase-cost").PurchaseCostQuote;
    }
  | {
      type: "advisor_contact";
      providerName: string;
      phone?: string;
      wechatId?: string;
      reason?: string;
      activeStaffNames?: string[];
    };

export type RentalMessageCard = CommonCard | RentalCard;

/** 三段分层工作记忆：换房或租转买时仅清 orderDraft，绝不丢失 preferences */
export type RentalSlots = {
  preferences?: {
    intent?: RentalIntent;
    bedrooms?: number;
    maxBudgetWan?: number;
    maxDailyCents?: number;
    hasElevator?: boolean;
    hasCentralHeating?: boolean;
    seaView?: boolean;
    hasVideo?: boolean;
    guests?: number;
    districtIds?: string[];
    notes?: string;
  };
  explore?: {
    mode?: RentalIntent;
    activeCommunityIds?: string[];
    activePropertyIds?: string[];
    lastQuery?: string;
    checkIn?: string;
    checkOut?: string;
    stayDays?: number;
  };
  orderDraft?: {
    kind?: RentalOrderKind;
    intent?: RentalIntent;
    propertyId?: string;
    viewingMode?: RentalViewingMode;
    date?: string;
    time?: string;
    checkIn?: string;
    checkOut?: string;
    guests?: number;
    remark?: string;
  };
};

export type ManagedProviderSummary = {
  id: string;
  name: string;
  role: "OWNER" | "STAFF";
  /** 若该成员账号已绑定至某条 ViewingStaff 顾问档案，透出其顾问姓名 */
  staffName?: string;
};

export type RentalBootstrapData = {
  city: { id: string; name: string };
  scopeProvider?: { id: string; name: string; phone?: string; intro?: string } | null;
  mode?: "buy" | "rent";
  featured: PropertySummary[];
  totalProperties: number;
  activeOrder: RentalOrderView | null;
  managedProviders?: ManagedProviderSummary[];
};

export type RentalDistrictOption = {
  id: string;
  name: string;
};

export type RentalCommunityOption = {
  id: string;
  name: string;
  districtId: string;
  count: number;
};

export type RentalListingsResponse = {
  city: { id: string; name: string };
  scopeProvider: { id: string; name: string } | null;
  districts: RentalDistrictOption[];
  communities: RentalCommunityOption[];
  items: PropertySummary[];
  total: number;
};

export type RentalUnitOption = {
  id: string;
  unitLabel: string;
  propertyId: string;
  propertyTitle: string;
  communityName: string;
};

export type RentalBlockView = {
  id: string;
  unitId: string;
  unitLabel: string;
  propertyId: string;
  propertyTitle: string;
  communityName: string;
  startDate: string;
  endDate: string;
  reason: string;
  createdAt: string;
};

/** 房产场景确定性交互动作（全部走 0-Token runAction 快车道；compare_properties.summarize=true 可触发单次精简 LLM 总结） */
export const rentalActionSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("quick"),
    name: z.enum(["compare_winter", "compare_buy", "compare_rent", "video_only", "my_orders"]),
  }),
  z.object({
    type: z.literal("refine_discover"),
    intent: z.enum(["SALE", "RENT"]).optional(),
    stayDays: z.number().int().min(2).max(180).optional(),
    hasVideo: z.boolean().optional(),
    seaView: z.boolean().optional(),
    hasCentralHeating: z.boolean().optional(),
    bedrooms: z.number().int().min(1).max(6).optional(),
  }),
  z.object({
    type: z.literal("view_property"),
    propertyId: z.string().min(1).max(64),
  }),
  z.object({
    type: z.literal("compare_properties"),
    propertyIds: z.array(z.string().min(1).max(64)).min(1).max(3),
    intent: z.enum(["SALE", "RENT"]).optional(),
    stayDays: z.number().int().min(2).max(180).optional(),
    summarize: z.boolean().optional(),
  }),
  z.object({
    type: z.literal("open_viewing_picker"),
    propertyId: z.string().min(1).max(64),
    intent: z.enum(["SALE", "RENT"]).optional(),
    preferredMode: z.enum(["IN_PERSON", "VIDEO"]).optional(),
  }),
  z.object({
    type: z.literal("pick_viewing_slot"),
    propertyId: z.string().min(1).max(64),
    intent: z.enum(["SALE", "RENT"]),
    viewingMode: z.enum(["IN_PERSON", "VIDEO"]),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    time: z.string().regex(/^\d{2}:\d{2}$/),
    guests: z.number().int().min(1).max(10).optional(),
  }),
  z.object({
    type: z.literal("open_stay_calendar"),
    propertyId: z.string().min(1).max(64),
    checkIn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    checkOut: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    days: z.number().int().min(2).max(180).optional(),
    guests: z.number().int().min(1).max(10).optional(),
  }),
  z.object({
    type: z.literal("pick_stay_dates"),
    propertyId: z.string().min(1).max(64),
    checkIn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    checkOut: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    guests: z.number().int().min(1).max(10).optional(),
  }),
  z.object({
    type: z.literal("show_order"),
    orderId: z.string().min(1).max(64),
  }),
  z.object({
    type: z.literal("community_guide"),
    communityId: z.string().min(1).max(64),
  }),
]);

export type RentalAction = z.infer<typeof rentalActionSchema>;

export const RENTAL_QUICK_LABELS: Record<Extract<RentalAction, { type: "quick" }>["name"], string> = {
  compare_winter: "对比过冬供暖好房",
  compare_buy: "对比热销海景房",
  compare_rent: "按天/月租房推荐",
  video_only: "只看有实拍视频",
  my_orders: "我的看房/租房单",
};

/** 极速录房草稿缺失必填项的中文标签（客户端与服务端共用） */
export const MISSING_FIELD_LABELS: Record<string, string> = {
  communityId: "所属小区",
  title: "房源标题",
  layout: "户型",
  areaSqm: "建筑面积（㎡）",
  saleOrRent: "租/售类型（至少开启一项）",
  "saleConfig.listPriceWan": "挂牌售价（万元）",
  "rentConfig.baseDailyCents": "基准日租（元/晚）",
};

/** 确定性计算草稿发布前缺失的必填项（纯函数，客户端实时提示与服务端校验共用单一来源） */
export function computeDraftMissingFields(payload: {
  communityId?: string | null;
  title?: string | null;
  layout?: string | null;
  areaSqm?: number | null;
  saleEnabled?: boolean;
  saleConfig?: { listPriceWan?: number | null } | null;
  rentEnabled?: boolean;
  rentConfig?: { baseDailyCents?: number | null } | null;
}): string[] {
  const missing: string[] = [];
  if (!payload.communityId?.trim()) missing.push("communityId");
  if (!payload.title?.trim() || payload.title.trim().length < 2) missing.push("title");
  if (!payload.layout?.trim() || payload.layout.trim().length < 2) missing.push("layout");
  if (typeof payload.areaSqm !== "number" || !Number.isFinite(payload.areaSqm) || payload.areaSqm <= 0) {
    missing.push("areaSqm");
  }
  const saleOn = Boolean(payload.saleEnabled);
  const rentOn = Boolean(payload.rentEnabled);
  if (!saleOn && !rentOn) {
    missing.push("saleOrRent");
  }
  if (saleOn) {
    const p = payload.saleConfig?.listPriceWan;
    if (typeof p !== "number" || !Number.isFinite(p) || p <= 0) missing.push("saleConfig.listPriceWan");
  }
  if (rentOn) {
    const c = payload.rentConfig?.baseDailyCents;
    if (typeof c !== "number" || !Number.isFinite(c) || c <= 0) missing.push("rentConfig.baseDailyCents");
  }
  return missing;
}

export function formatRentalCardNote(card: RentalMessageCard): string {
  if (isCommonCard(card)) return formatCommonCardNote(card);
  switch (card.type) {
    case "property_comparison":
      return `[展示房源对比(${card.intent})：${card.items.map((p) => `${p.communityName}-${p.title}(${p.id})`).join("、")}]`;
    case "property_detail":
      return `[展示房源详情：${card.property.title}(${card.property.id})，视频=${card.property.hasVideo ? "有" : "无"}]`;
    case "viewing_slot_picker":
      return `[展示看房时段卡：${card.propertyTitle}]`;
    case "stay_calendar_quote":
      return `[展示租房算价卡：${card.propertyTitle} ${card.checkIn}~${card.checkOut}]`;
    case "rental_confirm":
      return `[展示意向确认卡(${card.kind})：${card.summary.propertyTitle} ${card.summary.scheduleText}]`;
    case "rental_order_status":
      return `[意向单 ${card.order.orderNo}：${card.order.propertyTitle} ${card.order.statusText}]`;
    case "purchase_cost_quote":
      return `[展示购房成本粗算：总价${card.quote.listPriceWan}万，首付${card.quote.downPaymentWan}万，月供¥${card.quote.monthlyPaymentYuan}]`;
    case "advisor_contact":
      return `[展示顾问联系卡：${card.providerName}]`;
  }
}
