import { Suspense } from "react";
import Listings from "@/scenes/rental/ui/Listings";

/** 从 /rental 对话页进入时的拦截全屏层：返回手势即回到原对话进度 */
export default function RentalListingsOverlay() {
  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-[#EFECE6]">
      <Suspense fallback={null}>
        <Listings mode="overlay" />
      </Suspense>
    </div>
  );
}
