import { Suspense } from "react";
import ChatApp from "@/components/chat/ChatApp";
import Splash from "@/components/chat/Splash";

// 页面 1：AI 对话主页（理发预约场景；用户模式 / 商家模式 ?m= / 评价 ?r= / 预约状态 ?b= / 店主绑定 ?mb=）
export default function Page() {
  return (
    <Suspense fallback={<Splash />}>
      <ChatApp sceneId="haircut" />
    </Suspense>
  );
}
