// 前后端共享的卡片协议与流式事件定义（不要在这里引入服务端模块）。
// 卡片数据由工具 / 确定性接口生成，大模型只决定“调用哪个工具”，不直接产出卡片内容。

export type StyleItem = {
  id: string;
  title: string;
  img: string;
  priceText: string;
  tags: string[];
  gender: string;
  description?: string;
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
  remark?: string;
  area?: string;
  reviewed: boolean;
  canCancel: boolean;
  customerPhone?: string;
};

export type Card =
  | { type: "styles"; items: StyleItem[]; gender?: string; total: number }
  | { type: "picked_style"; style: StyleItem }
  | { type: "shop"; shop: ShopInfo }
  | {
      type: "booking_confirm";
      token: string;
      expiresAt: string;
      summary: { styleTitle?: string; serviceName: string; startText: string; people: number; priceText: string; address: string; remark?: string };
    }
  | { type: "notice"; level: "info" | "success" | "warn"; text: string; bookingId?: string; replies?: string[] }
  | { type: "booking_status"; booking: BookingView }
  | { type: "review"; bookingId: string; title: string }
  | { type: "area"; bookingId: string; options: string[] };

export type ChatMessage = {
  id: string;
  role: "user" | "assistant" | "event";
  content?: string | null;
  cards?: Card[];
  suggestions?: string[];
  createdAt: string;
};

/** /api/chat 返回的 NDJSON 流事件，每行一条 */
export type StreamEvent =
  | { t: "text"; d: string }
  | { t: "card"; d: Card }
  | { t: "suggest"; d: string[] }
  | { t: "error"; d: string }
  | { t: "done"; id: string };

/** /api/chat 请求中的结构化动作（卡片点击、快捷按钮） */
export type ChatAction =
  | { type: "quick"; name: "styles" | "book" | "shop" | "mine" }
  | { type: "pick_style"; styleId: string }
  | { type: "show_styles"; gender?: "male" | "female" };
