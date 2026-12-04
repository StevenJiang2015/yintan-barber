import { db } from "@/core/db";
import type { ShopInfo } from "../cards";

// MVP 单店铺：取第一家店。多店铺时改为按入口参数（如带参二维码 scene）选择店铺。
export async function getShop() {
  const shop = await db.shop.findFirst({ orderBy: { id: "asc" } });
  if (!shop) throw new Error("店铺数据不存在，请先运行 npm run db:seed");
  return shop;
}

export type OpenHours = ([string, string] | null)[];

export function hoursText(openHours: unknown): string {
  const hours = openHours as OpenHours;
  const first = hours.find(Boolean);
  const closed = hours.map((h, i) => (h ? null : "日一二三四五六"[i])).filter(Boolean);
  return `${first ? `${first[0]}-${first[1]}` : "暂停营业"}${closed.length ? `（周${closed.join("、")}休息）` : "（全年无休）"}`;
}

export function toShopInfo(shop: Awaited<ReturnType<typeof getShop>>): ShopInfo {
  return { name: shop.name, address: shop.address, phone: shop.phone, lat: shop.lat, lng: shop.lng, hoursText: hoursText(shop.openHours) };
}
