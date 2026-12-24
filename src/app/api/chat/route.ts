import { after } from "next/server";
import { chatEnvelopeSchema, handleChatTurn } from "@/core/agent/chat";
import { handle, parseJsonBodyWithLimit } from "@/core/http";
import { getOrCreateUser } from "@/core/session";
import { withScene } from "@/scenes";

export const maxDuration = 60;
const MAX_CHAT_BODY_BYTES = 16 * 1024;

/** 对话接口（NDJSON 流）。按请求中的 scene（缺省为默认场景）选择场景插件，管线逻辑在 core/agent/chat.ts。 */
export const POST = handle(async (req: Request) => {
  const input = await parseJsonBodyWithLimit(req, chatEnvelopeSchema, MAX_CHAT_BODY_BYTES);
  const user = await getOrCreateUser();
  const realIp = req.headers.get("x-real-ip")?.trim().slice(0, 64) || undefined;
  return withScene(input.scene, (scene) =>
    handleChatTurn(scene, user, input, {
      scheduleBackground: (fn) => after(fn),
      ip: realIp,
    }),
  );
});
