// 图片地址：配置了 OSS 时走 OSS 图片处理生成缩略图；否则用内置 SVG 占位图（/api/placeholder）。
// 注意：发型图必须使用店家实拍或已授权图片。
export function imageUrl(key: string, width = 400, label?: string): string {
  const base = process.env.IMAGE_BASE_URL?.replace(/\/$/, "");
  if (base) return `${base}/${key}?x-oss-process=image/resize,w_${width}/format,webp`;
  const q = new URLSearchParams({ k: key, w: String(width) });
  if (label) q.set("t", label);
  return `/api/placeholder?${q.toString()}`;
}
