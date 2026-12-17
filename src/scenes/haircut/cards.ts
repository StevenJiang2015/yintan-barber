import { z } from "zod";
import { formatCommonCardNote, isCommonCard, type CommonCard } from "@/core/cards";

// 理发预约场景专属卡片、交互动作与对话槽位定义（前后端共享，严禁引入数据库或 Node 专属模块）。

export const HAIRCUT_SCENE_ID = "haircut";

export type StyleItem = {
  id: string;
  title: string;
  img: string;
  priceText: string;
  durationMin?: number;
  serviceName?: string;
  tags: string[];
  gender: string;
  description?: string;
};

export type StylistOption = {
  id: string;
  name: string;
  role?: string;
  isDefault?: boolean;
};

export type ScheduleDay = {
  date: string; // YYYY-MM-DD
  label: string; // 今天 / 明天 / 周X
  shortDate: string; // MM/DD
  status: "可约" | "紧张" | "已满";
  slots: { time: string; available: boolean }[];
};

export type ShopInfo = {
  name: string;
  address: string;
  phone: string;
  lat: number;
  lng: number;
  hoursText: string;
};

export type BookingView = {
  id: string;
  bookingNo: string;
  status: "PENDING" | "CONFIRMED" | "REJECTED" | "EXPIRED" | "CANCELLED" | "COMPLETED" | "NO_SHOW";
  statusText: string;
  startText: string;
  startAt: string;
  people: number;
  serviceName: string;
  styleTitle?: string;
  priceText: string;
  durationMin?: number;
  remark?: string;
  area?: string;
  reviewed: boolean;
  canCancel: boolean;
  customerPhone?: string;
};

export type HaircutBootstrapData = {
  shop: ShopInfo & {
    intro: string;
    banners: { kind: "style" | "shop"; img: string; styleId?: string; title?: string }[];
  };
  featuredStyles: StyleItem[];
  totalStyles: number;
  isOwner: boolean;
  active: BookingView | null;
};

export type HaircutCard =
  | { type: "styles"; items: StyleItem[]; gender?: string; total: number }
  | { type: "picked_style"; style: StyleItem }
  | {
      type: "slot_picker";
      style?: StyleItem;
      serviceName: string;
      priceText: string;
      durationMin: number;
      stylists: StylistOption[];
      schedule: ScheduleDay[];
      people: number;
    }
  | { type: "shop"; shop: ShopInfo }
  | {
      type: "booking_confirm";
      token: string;
      expiresAt: string;
      summary: {
        styleTitle?: string;
        serviceName: string;
        durationMin?: number;
        startText: string;
        people: number;
        priceText: string;
        address: string;
        remark?: string;
      };
    }
  | { type: "booking_status"; booking: BookingView }
  | { type: "area"; bookingId: string; options: string[] }
  | { type: "review"; bookingId: string; title: string };

/** 理发场景对话中可能出现的全部卡片：核心通用卡片 + 场景专属卡片 */
export type HaircutMessageCard = CommonCard | HaircutCard;

/** 理发对话槽位（保存在 Conversation.slots 中） */
export type HaircutSlots = {
  styleId?: string;
  date?: string; // YYYY-MM-DD
  time?: string; // HH:mm
  people?: number;
  remark?: string;
  gender?: "male" | "female";
  /** 刚完成评价打分，下一句话作为评价感受写入 */
  reviewBookingId?: string;
};

/** 理发场景的结构化交互动作（单一 Zod 定义，供接口校验与前端类型共享） */
export const haircutActionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("quick"), name: z.enum(["styles", "book", "shop", "mine"]) }),
  z.object({ type: z.literal("show_booking"), bookingId: z.string().min(1).max(64) }),
  z.object({ type: z.literal("pick_style"), styleId: z.string() }),
  z.object({ type: z.literal("show_styles"), gender: z.enum(["male", "female"]).optional() }),
  z.object({
    type: z.literal("pick_slot"),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    time: z.string().regex(/^\d{2}:\d{2}$/),
    people: z.number().int().min(1).max(6).optional(),
    stylistName: z.string().max(20).optional(),
  }),
]);

export type HaircutAction = z.infer<typeof haircutActionSchema>;

export const HAIRCUT_QUICK_LABELS: Record<Extract<HaircutAction, { type: "quick" }>["name"], string> = {
  styles: "精选发型",
  book: "预约理发",
  shop: "门店地址",
  mine: "我的预约",
};

/** 将卡片压缩为简短文本摘要，供大模型理解历史上下文 */
export function formatHaircutCardNote(card: HaircutMessageCard): string {
  if (isCommonCard(card)) return formatCommonCardNote(card);
  switch (card.type) {
    case "styles":
      return `[展示发型：${card.items.map((i) => `${i.title}(${i.id})`).join("、")}]`;
    case "picked_style":
      return `[用户选中款式：${card.style.title}(${card.style.id})]`;
    case "slot_picker":
      return `[展示时间选择卡：${card.style?.title ?? card.serviceName}]`;
    case "booking_confirm":
      return `[展示确认卡：${card.summary.startText} ${card.summary.people}人]`;
    case "booking_status":
      return `[预约 ${card.booking.bookingNo}：${card.booking.startText} ${card.booking.statusText}]`;
    default:
      return `[${card.type}]`;
  }
}
