import { type NextRequest } from "next/server";

// 内置占位图（未配置 OSS 时使用，纯视觉背景，文字由前端卡片叠层展示避免重叠）。正式图片请上传店家实拍/授权图片到 OSS 并配置 IMAGE_BASE_URL。
const PALETTES = [
  ["#0f766e", "#134e4a"],
  ["#1e293b", "#155e75"],
  ["#78350f", "#292524"],
  ["#064e3b", "#1c1917"],
  ["#1e3a5f", "#0f766e"],
  ["#4c1d3d", "#1f2937"],
];

export function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  const key = q.get("k") ?? "x";
  const w = Math.min(Number(q.get("w")) || 400, 1200);
  const h = Math.round((w * 4) / 3);
  const hash = [...key].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7);
  const [a, b] = PALETTES[hash % PALETTES.length];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 300 400">
<defs>
  <linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient>
  <radialGradient id="glow" cx="0.3" cy="0.25" r="0.65"><stop offset="0" stop-color="#ffffff" stop-opacity="0.18"/><stop offset="1" stop-color="#ffffff" stop-opacity="0"/></radialGradient>
</defs>
<rect width="300" height="400" fill="url(#g)"/>
<rect width="300" height="400" fill="url(#glow)"/>
<circle cx="150" cy="165" r="56" fill="#ffffff" fill-opacity="0.10"/>
<text x="150" y="186" font-size="56" text-anchor="middle">💈</text>
</svg>`;
  return new Response(svg, { headers: { "content-type": "image/svg+xml", "cache-control": "public, max-age=86400" } });
}
