import { Suspense } from "react";
import Gallery from "@/components/gallery/Gallery";

// 页面 2：从对话页进入时的全屏层（拦截路由）。微信返回手势 = 关闭全屏层，对话完好无损。
export default function GalleryOverlay() {
  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-[#EFECE6]">
      <Suspense fallback={null}>
        <Gallery mode="overlay" />
      </Suspense>
    </div>
  );
}
