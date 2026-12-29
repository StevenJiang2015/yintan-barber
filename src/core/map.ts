// 跨场景通用地图导航纯函数（统一使用 GCJ-02 坐标系，零外部依赖）。

export type MapNavLinks = {
  amap: string;
  tencent: string;
  baidu: string;
};

/** 校验经纬度是否为有效的非零地理坐标（排除 null/undefined/NaN/(0,0)/越界） */
export function isValidGeoPoint(lat?: number | null, lng?: number | null): lat is number {
  if (typeof lat !== "number" || typeof lng !== "number") return false;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (lat === 0 && lng === 0) return false;
  if (lat < -90 || lat > 90) return false;
  if (lng < -180 || lng > 180) return false;
  return true;
}

/** 地址文本兜底：优先使用显式 address，否则按「城市 · 片区 · 小区名」拼装 */
export function formatLocationAddress(input: {
  cityName: string;
  districtName?: string | null;
  communityName: string;
  address?: string | null;
}): string {
  const explicit = input.address?.trim();
  if (explicit) return explicit;
  return [input.cityName, input.districtName, input.communityName].filter(Boolean).join(" · ");
}

/** 构造三大移动端地图 URI（均按 GCJ-02 坐标传入，避免百度偏移；无需微信 JS-SDK） */
export function buildMapNavLinks(input: {
  name: string;
  address?: string;
  lat: number;
  lng: number;
}): MapNavLinks {
  const encName = encodeURIComponent(input.name);
  const encAddr = encodeURIComponent(input.address?.trim() || input.name);
  return {
    amap: `https://uri.amap.com/marker?position=${input.lng},${input.lat}&name=${encName}&src=yintan&coordinate=gaode&callnative=1`,
    tencent: `https://apis.map.qq.com/uri/v1/marker?marker=coord:${input.lat},${input.lng};title:${encName};addr:${encAddr}&referer=yintan`,
    baidu: `https://api.map.baidu.com/marker?location=${input.lat},${input.lng}&title=${encName}&content=${encAddr}&output=html&coord_type=gcj02&src=yintan`,
  };
}
