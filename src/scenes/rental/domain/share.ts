// P0-4 单套房直达深链与一键朋友圈文案（纯函数、零 Token、零幻觉）

export type ShareablePropertyInput = {
  id: string;
  providerId: string;
  title: string;
  communityName: string;
  layout: string;
  areaSqm: number;
  hasVideo: boolean;
  saleEnabled: boolean;
  saleListPriceWan: number | null;
  rentEnabled: boolean;
  rentBaseDailyYuan: number | null;
};

/** 构造单套房直达深链（城市由服务端依据 Provider.cityId 权威推导） */
export function buildPropertySharePath(providerId: string, propertyId: string, src?: string): string {
  const qs = new URLSearchParams({ p: providerId, prop: propertyId });
  if (src) qs.set("src", src);
  return `/rental?${qs.toString()}`;
}

/** 在已有站内/完整 URL 上幂等追加渠道归因参数 src */
export function appendTrafficSource(url: string, src: string): string {
  if (!url) return url;
  if (/^https?:\/\//i.test(url)) {
    const parsed = new URL(url);
    parsed.searchParams.set("src", src);
    return parsed.toString();
  }
  const [pathPart, queryPart = ""] = url.split("?");
  const qs = new URLSearchParams(queryPart);
  qs.set("src", src);
  return `${pathPart}?${qs.toString()}`;
}

/** 纯函数：基于真实库表字段生成可直接粘贴发朋友圈的 4 行文案（链接自动附带 src=pyq 归因） */
export function buildMomentsCopy(p: ShareablePropertyInput, fullShareUrl: string): string {
  const pyqUrl = appendTrafficSource(fullShareUrl, "pyq");
  const specParts = [p.communityName, p.layout, `${p.areaSqm}㎡`, p.hasVideo ? "含实拍视频" : ""].filter(Boolean);
  const priceParts: string[] = [];
  if (p.saleEnabled && p.saleListPriceWan !== null) {
    priceParts.push(`售 ${p.saleListPriceWan} 万`);
  }
  if (p.rentEnabled && p.rentBaseDailyYuan !== null) {
    priceParts.push(`租 ¥${p.rentBaseDailyYuan}/晚起`);
  }

  const lines = [
    `🏠 ${p.title}`,
    `📍 ${specParts.join(" · ")}`,
    ...(priceParts.length ? [`💰 ${priceParts.join(" ｜ ")}`] : []),
    "👇 点开看实拍细节、问 AI 对比或预约看房：",
    pyqUrl,
  ];
  return lines.join("\n");
}
