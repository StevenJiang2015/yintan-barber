import { db } from "@/core/db";

export type WechatSceneTarget =
  | { kind: "rental_provider"; providerId: string }
  | { kind: "rental_city"; cityId: string }
  | { kind: "haircut_shop"; shopId: string };

/**
 * 解析微信服务号带参二维码 EventKey（兼容首次关注 `qrscene_` 前缀与已关注 `SCAN` 原始值）：
 * - `rp:<providerId>` → 房产单商户私域空间（/rental?p=<providerId>）
 * - `rc:<cityId>`     → 房产同城聚合空间（/rental?city=<cityId>）
 * - `hc:<shopId>`     → 理发单门店空间（/?s=<shopId>）
 */
export function parseWechatSceneKey(rawEventKey?: string | null): WechatSceneTarget | null {
  if (!rawEventKey) return null;
  const cleaned = rawEventKey.trim().replace(/^qrscene_/, "");
  if (!cleaned) return null;

  const rp = /^rp:([A-Za-z0-9_-]{1,60})$/.exec(cleaned);
  if (rp) return { kind: "rental_provider", providerId: rp[1] };

  const rc = /^rc:([A-Za-z0-9_-]{1,32})$/.exec(cleaned);
  if (rc) return { kind: "rental_city", cityId: rc[1] };

  const hc = /^hc:([A-Za-z0-9_-]{1,60})$/.exec(cleaned);
  if (hc) return { kind: "haircut_shop", shopId: hc[1] };

  return null;
}

/** 构造统一服务号被动回复文案（5 秒超时内完成，点击直达对应商户私域 H5） */
export async function buildWechatAutoReply(params: {
  msgType?: string;
  event?: string;
  eventKey?: string;
  baseUrl: string;
}): Promise<string | null> {
  const base = params.baseUrl.replace(/\/$/, "");
  const isScanOrSubscribe =
    params.msgType === "event" && (params.event === "subscribe" || params.event === "SCAN");

  if (isScanOrSubscribe) {
    const target = parseWechatSceneKey(params.eventKey);
    if (target?.kind === "rental_provider") {
      const provider = await db.provider.findFirst({
        where: { id: target.providerId, sceneId: "rental", status: "ACTIVE" },
        select: { id: true, name: true, config: true },
      });
      if (provider) {
        const intro = (provider.config as { intro?: string } | null)?.intro;
        const chatUrl = `${base}/rental?p=${encodeURIComponent(provider.id)}`;
        const listingsUrl = `${base}/rental/listings?p=${encodeURIComponent(provider.id)}`;
        return [
          `欢迎来到「${provider.name}」专属 AI 看房/租房空间！`,
          intro ? `${intro}` : "看在售房源实拍视频、问小区供暖配套、或一键预约带看，24小时随时自助查询：",
          `<a href="${chatUrl}">👉 点击进入【${provider.name}】AI 选房顾问</a>`,
          `<a href="${listingsUrl}">📋 直接浏览本店全部房源库</a>`,
        ].join("\n");
      }
      const fallbackUrl = `${base}/rental`;
      return `欢迎使用二手房租售 AI 看房/租房助手！\n<a href="${fallbackUrl}">👉 点击进入找房首页</a>`;
    }

    if (target?.kind === "rental_city") {
      const cityUrl = `${base}/rental?city=${encodeURIComponent(target.cityId)}`;
      return `欢迎使用旅居 AI 看房/租房助手！\n<a href="${cityUrl}">👉 点击开始智能对比找房</a>`;
    }

    if (target?.kind === "haircut_shop") {
      const shopUrl = `${base}/?s=${encodeURIComponent(target.shopId)}`;
      return `欢迎光临！看发型、约时间、一键预约：\n<a href="${shopUrl}">👉 点击进入本店 AI 预约助手</a>`;
    }

    if (params.event === "subscribe") {
      return [
        "欢迎关注！选房看房、旅居短租或理发预约，一句话搞定：",
        `<a href="${base}/rental">🏠 点击进入旅居/二手房 AI 选房</a>`,
        `<a href="${base}/">💈 点击进入理发 AI 预约</a>`,
      ].join("\n");
    }
    return null;
  }

  if (params.msgType === "text") {
    return [
      "我是您的 24 小时 AI 预约与找房助手，请直接点击下方入口开始：",
      `<a href="${base}/rental">🏠 进入 AI 选房 / 预约看房</a>`,
      `<a href="${base}/">💈 进入理发 AI 预约</a>`,
    ].join("\n");
  }

  return null;
}
