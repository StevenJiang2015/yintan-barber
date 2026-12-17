import { Suspense } from "react";
import ChatApp from "@/components/chat/ChatApp";
import Splash from "@/components/chat/Splash";

// 买卖看房与按天租房场景主页：支持 /rental、/rental?mode=buy|rent、/rental?city=yintan、/rental?p=<providerId>
export default function RentalPage() {
  return (
    <Suspense fallback={<Splash />}>
      <ChatApp sceneId="rental" />
    </Suspense>
  );
}
