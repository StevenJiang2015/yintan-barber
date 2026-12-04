import { Suspense } from "react";
import Gallery from "@/components/gallery/Gallery";
import Splash from "@/components/chat/Splash";

// 页面 2：发型图库（直接打开 / 分享链接时的完整页）
export default function GalleryPage() {
  return (
    <Suspense fallback={<Splash />}>
      <Gallery mode="page" />
    </Suspense>
  );
}
