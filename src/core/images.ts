// 图片地址：key 可以是 http(s) 完整地址（外部图库，按宽度参数缩放）、OSS 对象 key（配置 IMAGE_BASE_URL 后走 OSS 图片处理），
// 其余情况使用内置 SVG 占位图（/api/placeholder）。
// 注意：正式运营必须使用店家实拍或已授权图片；外部图库地址在国内网络下可能较慢，上线前应转存到 OSS。
export function imageUrl(key: string, width = 400, label?: string): string {
  if (/^https?:\/\//.test(key)) {
    const url = new URL(key);
    url.searchParams.set("w", String(width)); // 前端放大图片时会把 w=400 替换成更大的宽度
    return url.toString();
  }
  const base = process.env.IMAGE_BASE_URL?.replace(/\/$/, "");
  if (base) return `${base}/${key}?x-oss-process=image/resize,w_${width}/format,webp`;
  const q = new URLSearchParams({ k: key, w: String(width) });
  if (label) q.set("t", label);
  return `/api/placeholder?${q.toString()}`;
}
