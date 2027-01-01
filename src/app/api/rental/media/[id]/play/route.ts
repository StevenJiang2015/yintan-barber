import { NextResponse, type NextRequest } from "next/server";
import { clientIp, fail, handle } from "@/core/http";
import { getSessionUser } from "@/core/session";
import { requestVideoPlay } from "@/scenes/rental/domain/media-play";

/**
 * 按次签发房源视频短时效 CDN 播放地址（POST：有计费副作用，避免被预取/爬虫 GET 触发）。
 * 返回 { status: "ok", url, expiresAt } 或 { status: "fallback", reason, message }（前端降级为封面 + 预约视频带看）。
 */
export const POST = handle(async (req: NextRequest, context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  const user = await getSessionUser();
  if (!user) throw fail(401, "no_session", "请先刷新页面建立会话");
  const source = req.nextUrl.searchParams.get("src") ?? undefined;
  const result = await requestVideoPlay({ mediaId: id.slice(0, 64), userId: user.id, ip: clientIp(req), source });
  return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
});
