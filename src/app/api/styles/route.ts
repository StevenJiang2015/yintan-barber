import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/lib/db";
import { handle } from "@/lib/http";
import { getShop } from "@/lib/shop";
import { toStyleItem } from "@/lib/agent/tools";

/** 图库数据（确定性接口，不经过 AI） */
export const GET = handle(async (req: NextRequest) => {
  const g = req.nextUrl.searchParams.get("g");
  const shop = await getShop();
  const styles = await db.style.findMany({
    where: { shopId: shop.id, active: true, ...(g === "male" || g === "female" ? { gender: { in: [g, "unisex"] } } : {}) },
    include: { service: true },
    orderBy: { sort: "asc" },
  });
  return NextResponse.json({ items: styles.map(toStyleItem) });
});
