import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/core/db";
import { clientIp, handle } from "@/core/http";
import { checkRateLimit } from "@/core/quota";
import { getShop } from "@/scenes/haircut/domain/shop";
import { toStyleItem } from "@/scenes/haircut/tools";

/** 图库数据（确定性接口，不经过 AI） */
export const GET = handle(async (req: NextRequest) => {
  await checkRateLimit(`styles:ip:${clientIp(req)}`, 60, 60_000);
  const g = req.nextUrl.searchParams.get("g");
  const shop = await getShop();
  const styles = await db.style.findMany({
    where: { shopId: shop.id, active: true, ...(g === "male" || g === "female" ? { gender: { in: [g, "unisex"] } } : {}) },
    include: { service: true },
    orderBy: { sort: "asc" },
  });
  return NextResponse.json({ items: styles.map(toStyleItem) });
});
