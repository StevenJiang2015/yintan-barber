import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  // Docker（阿里云）构建时输出 standalone；Vercel 构建时不需要
  output: process.env.BUILD_STANDALONE === "1" ? "standalone" : undefined,
  poweredByHeader: false,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async headers() {
    // 微信内置浏览器会强缓存 HTML，发布后用户看到旧页面；HTML 禁止缓存（静态资源带哈希，不受影响）
    return [{ source: "/((?!_next/static|api/placeholder).*)", headers: [{ key: "Cache-Control", value: "no-cache" }] }];
  },
};

export default nextConfig;
