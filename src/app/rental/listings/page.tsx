import { Suspense } from "react";
import Splash from "@/components/chat/Splash";
import Listings from "@/scenes/rental/ui/Listings";

/** 房源库与勾选对比（直接打开 / 分享链接时的完整页） */
export default function RentalListingsPage() {
  return (
    <Suspense fallback={<Splash />}>
      <Listings mode="page" />
    </Suspense>
  );
}
