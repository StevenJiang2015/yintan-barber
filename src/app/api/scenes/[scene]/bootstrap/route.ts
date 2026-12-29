import { NextResponse, type NextRequest } from "next/server";
import { env } from "@/core/env";
import { clientIp, handle } from "@/core/http";
import { maskPhone } from "@/core/phone";
import { checkRateLimit } from "@/core/quota";
import { DEFAULT_SCENE_SCOPE } from "@/core/scene";
import { getOrCreateUser } from "@/core/session";
import { withScene } from "@/scenes";

function extractScopeParams(req: NextRequest): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of req.nextUrl.searchParams.entries()) {
    out[k] = v;
  }
  return out;
}

/** 统一场景启动数据接口：返回当前用户基础信息、归一化作用域与场景定制 bootstrap 数据 */
export const GET = handle(async (req: NextRequest, context: { params: Promise<{ scene: string }> }) => {
  await checkRateLimit(`bootstrap:ip:${clientIp(req)}`, 60, 60_000);
  const { scene: sceneParam } = await context.params;
  const user = await getOrCreateUser();
  await checkRateLimit(`bootstrap:user:${user.id}`, 30, 60_000);
  const rawScope = extractScopeParams(req);
  const e = env();

  const payload = await withScene(sceneParam, async (scene) => {
    const scope = scene.resolveScope ? scene.resolveScope(rawScope) : DEFAULT_SCENE_SCOPE;
    const data = scene.bootstrap ? await scene.bootstrap(user, scope) : {};
    return {
      scene: scene.id,
      scopeKey: scope.scopeKey,
      user: {
        id: user.id,
        hasPhone: !!user.phone,
        phoneMasked: maskPhone(user.phone),
        wechat: !!user.openid,
      },
      demo: e.demo,
      smsMock: e.SMS_MODE === "mock",
      data,
    };
  });

  return NextResponse.json(payload);
});
