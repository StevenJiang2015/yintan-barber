import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "银滩造型 · AI 预约",
  description: "乳山银滩 AI 服务平台 · 理发预约",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  viewportFit: "cover",
  themeColor: "#ffffff",
};

// overlay 槽位：从对话页进入图库时，以全屏层（拦截路由）覆盖在对话之上，返回时对话状态不丢失
export default function RootLayout({ children, overlay }: LayoutProps<"/">) {
  return (
    <html lang="zh-CN">
      <body>
        {children}
        {overlay}
      </body>
    </html>
  );
}
