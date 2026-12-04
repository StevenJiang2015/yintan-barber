import { type NextRequest } from "next/server";

// 内置占位图（未配置 OSS 时使用）。正式图片请上传店家实拍/授权图片到 OSS 并配置 IMAGE_BASE_URL。
const PALETTES = [
  ["#1f2937", "#b45309"],
  ["#0f766e", "#164e63"],
  ["#7c2d12", "#9f1239"],
  ["#312e81", "#0369a1"],
  ["#3f6212", "#065f46"],
  ["#831843", "#6b21a8"],
];

const esc = (s: string) => s.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  const key = q.get("k") ?? "x";
  const title = esc((q.get("t") ?? "").slice(0, 12));
  const w = Math.min(Number(q.get("w")) || 400, 1200);
  const h = Math.round((w * 4) / 3);
  const hash = [...key].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7);
  const [a, b] = PALETTES[hash % PALETTES.length];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 300 400">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs>
<rect width="300" height="400" fill="url(#g)"/>
<circle cx="150" cy="150" r="62" fill="#ffffff" fill-opacity="0.12"/>
<text x="150" y="172" font-size="64" text-anchor="middle">💈</text>
<text x="150" y="290" font-size="26" fill="#fff" text-anchor="middle" font-family="sans-serif" font-weight="bold">${title}</text>
<text x="150" y="330" font-size="14" fill="#fff" fill-opacity="0.7" text-anchor="middle" font-family="sans-serif">示意图 · 请替换为店家实拍</text>
</svg>`;
  return new Response(svg, { headers: { "content-type": "image/svg+xml", "cache-control": "public, max-age=86400" } });
}
