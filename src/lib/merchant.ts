import { env } from "./env";
import { getSessionUser } from "./session";
import { getShop } from "./shop";
import { verifyToken, type MerchantPayload } from "./tokens";

type Shop = Awaited<ReturnType<typeof getShop>>;
type User = NonNullable<Awaited<ReturnType<typeof getSessionUser>>>;

export function isShopOwner(shop: Shop, user: User | null) {
  if (!user) return false;
  return shop.ownerUserId === user.id || (!!user.openid && shop.ownerOpenid === user.openid);
}

/**
 * 商家操作鉴权。正式环境：打开者必须是已绑定的店主（链接被转发也无法操作）。
 * 演示模式（DEMO_MODE=true）：持有签名链接即可，方便合作伙伴用任意手机体验店主角色。
 */
export async function merchantAccess(bookingId: string | null, token: string | null | undefined) {
  const [shop, user] = await Promise.all([getShop(), getSessionUser()]);
  const owner = isShopOwner(shop, user);
  const sig = bookingId ? await verifyToken<MerchantPayload>(token, "merchant") : null;
  const sigOk = !!sig && sig.bid === bookingId;
  return { ok: owner || (env().demo && sigOk), owner, shop, user };
}
