import type { Shop, User } from "@/generated/prisma/client";
import { db } from "@/core/db";
import { env } from "@/core/env";
import { getSessionUser } from "@/core/session";
import { verifyMerchantLink, type MerchantPayload } from "./tokens";

export function isShopOwner(shop: Pick<Shop, "ownerUserId" | "ownerOpenid">, user: Pick<User, "id" | "openid"> | null) {
  if (!user) return false;
  return shop.ownerUserId === user.id || (!!user.openid && shop.ownerOpenid === user.openid);
}

/** 查询当前用户作为店主绑定的全部门店 */
export async function findOwnedShops(user: Pick<User, "id" | "openid"> | null): Promise<Shop[]> {
  if (!user) return [];
  return db.shop.findMany({
    where: {
      OR: [{ ownerUserId: user.id }, ...(user.openid ? [{ ownerOpenid: user.openid }] : [])],
    },
    orderBy: { id: "asc" },
  });
}

/** 纯鉴权判定（便于单测覆盖跨店越权场景）：严格以预约所属店铺为准 */
export function evaluateBookingMerchantAccess(params: {
  bookingId: string;
  shop: Pick<Shop, "id" | "ownerUserId" | "ownerOpenid">;
  user: Pick<User, "id" | "openid"> | null;
  sig: MerchantPayload | null;
  demo: boolean;
}) {
  const owner = isShopOwner(params.shop, params.user);
  const sigOk = !!params.sig && params.sig.bid === params.bookingId && params.sig.shopId === params.shop.id;
  return { ok: owner || (params.demo && sigOk), owner, sigOk };
}

/**
 * 商家操作鉴权：
 * - 指定 bookingId 时，必须基于该预约所属 shopId 判权（禁止回退到默认店铺，防止跨店越权）；
 * - 未指定 bookingId（如店主工作台列表）时，查询当前用户绑定的自有门店列表；
 * - 正式环境仅已绑定店主可操作；演示模式（DEMO_MODE=true）允许持有匹配预约与门店的签名链接操作。
 */
export async function merchantAccess(bookingId: string | null, token: string | null | undefined) {
  const user = await getSessionUser();

  if (bookingId) {
    const [booking, sig] = await Promise.all([
      db.booking.findUnique({ where: { id: bookingId }, include: { shop: true } }),
      verifyMerchantLink(token),
    ]);
    if (!booking) {
      return { ok: false, owner: false, shop: null, ownedShopIds: [] as string[], user };
    }
    const verdict = evaluateBookingMerchantAccess({
      bookingId,
      shop: booking.shop,
      user,
      sig,
      demo: env().demo,
    });
    return {
      ok: verdict.ok,
      owner: verdict.owner,
      shop: booking.shop,
      ownedShopIds: verdict.owner ? [booking.shop.id] : ([] as string[]),
      user,
    };
  }

  const ownedShops = await findOwnedShops(user);
  const owner = ownedShops.length > 0;
  return {
    ok: owner,
    owner,
    shop: ownedShops[0] ?? null,
    ownedShopIds: ownedShops.map((s) => s.id),
    user,
  };
}
