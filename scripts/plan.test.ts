import "dotenv/config";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

process.env.DATABASE_URL ||= "postgresql://postgres:postgres@localhost:54329/yintan";
process.env.SESSION_SECRET ||= "test-session-secret-0123456789abcdef";
process.env.TOKEN_SECRET ||= "test-token-secret-0123456789abcdef01";
process.env.CRON_SECRET ||= "test-cron-secret";
// 播放签发集成测试需要 CDN 域名与签名 Key（在 env() 首次缓存前设置）
process.env.DEMO_MODE = "true";
process.env.MEDIA_BASE_URL = "https://media.example.com";
process.env.MEDIA_CDN_AUTH_KEY = "test-cdn-private-key";
process.env.MEDIA_CDN_AUTH_TTL = "1800";

import { signAliyunRpc, aliyunPercentEncode } from "../src/core/adapters/aliyun";
import { buildEncryptedReply, decryptWechatMessage, encryptWechatMessage, msgSignature, verifyMsgSignature } from "../src/core/adapters/wechat-crypto";
import { db } from "../src/core/db";
import { clientIp } from "../src/core/http";
import { localDemoVideoUrl, signCdnTypeA, signedVideoUrl } from "../src/core/media";
import {
  evaluateCapacity,
  monthKeySh,
  msUntilNextMonthSh,
  parsePlanOverrides,
  PLAN_LIMITS,
  resolveEntitlement,
} from "../src/core/plan";
import { planReminderText } from "../src/core/plan-reminder";
import { evaluateReconcile } from "../src/core/video-reconcile";
import { assertVideoStorageKeys, importRentalBundle, PlanLimitError } from "../src/scenes/rental/domain/import";
import { estimateVideoMb, requestVideoPlay, videoMonthBucket, videoUrlTtlSec } from "../src/scenes/rental/domain/media-play";

const DAY = 24 * 3600 * 1000;
const NOW = new Date("2026-12-20T02:00:00Z"); // 上海 10:00

test("PLAN_LIMITS：已确认的三档定价与额度", () => {
  assert.deepEqual(
    Object.values(PLAN_LIMITS).map((l) => [l.priceYuan, l.staff, l.activeProperties, l.videoMbMonth / 1024]),
    [
      [999, 2, 30, 20],
      [1999, 5, 100, 60],
      [3999, 10, 250, 200],
    ],
  );
});

test("resolveEntitlement：ACTIVE / GRACE / LAPSED 边界与覆盖额度", () => {
  const base = { plan: "BASIC" as const, planOverrides: {}, status: "ACTIVE" };
  assert.equal(resolveEntitlement({ ...base, planExpiresAt: null }, NOW).state, "ACTIVE");
  assert.equal(resolveEntitlement({ ...base, planExpiresAt: new Date(NOW.getTime() + DAY) }, NOW).daysLeft, 1);
  assert.equal(resolveEntitlement({ ...base, planExpiresAt: new Date(NOW.getTime() - 1) }, NOW).state, "GRACE");
  assert.equal(resolveEntitlement({ ...base, planExpiresAt: new Date(NOW.getTime() - 7 * DAY + 1000) }, NOW).state, "GRACE");
  assert.equal(resolveEntitlement({ ...base, planExpiresAt: new Date(NOW.getTime() - 7 * DAY) }, NOW).state, "LAPSED");
  assert.equal(resolveEntitlement({ ...base, planExpiresAt: null, status: "SUSPENDED" }, NOW).state, "LAPSED");

  const ent = resolveEntitlement({ ...base, planExpiresAt: null, planOverrides: { activeProperties: 40, staff: -1, bogus: 9, videoMbMonth: 1.5 } }, NOW);
  assert.equal(ent.limits.activeProperties, 40);
  assert.equal(ent.limits.staff, 2, "非法覆盖值被忽略");
  assert.equal(ent.limits.videoMbMonth, 20 * 1024);
  assert.deepEqual(parsePlanOverrides([1, 2]), {});
});

test("evaluateCapacity：只拦新增；LAPSED 拒绝新增", () => {
  const ent = resolveEntitlement({ plan: "BASIC", planExpiresAt: null, planOverrides: {}, status: "ACTIVE" }, NOW);
  assert.equal(evaluateCapacity(ent, "activeProperties", 29, 1).ok, true);
  const over = evaluateCapacity(ent, "activeProperties", 30, 1);
  assert.equal(over.ok, false);
  assert.equal(!over.ok && over.code, "plan_limit");
  assert.equal(evaluateCapacity(ent, "activeProperties", 45, 0).ok, true, "存量超额但无净新增时放行");
  const lapsed = { ...ent, state: "LAPSED" as const };
  const d = evaluateCapacity(lapsed, "activeProperties", 0, 1);
  assert.equal(!d.ok && d.code, "plan_lapsed");
});

test("上海时区月桶：跨月边界与 TTL", () => {
  assert.equal(monthKeySh(new Date("2026-12-31T15:59:59Z")), "202612");
  assert.equal(monthKeySh(new Date("2026-12-31T16:00:00Z")), "202701");
  assert.equal(msUntilNextMonthSh(new Date("2026-12-31T15:00:00Z")), 3600_000);
});

test("视频估算：按时长 × 码率上限，缺时长按 50MB；签名 TTL 夹在 10 分钟–2 小时", () => {
  assert.equal(estimateVideoMb(60, 3400), 25);
  assert.equal(estimateVideoMb(null, 3400), 50);
  assert.equal(estimateVideoMb(1, 200), 1);
  assert.equal(videoUrlTtlSec(30), 600);
  assert.equal(videoUrlTtlSec(1200), 3600);
  assert.equal(videoUrlTtlSec(9999), 7200);
});

test("CDN A 型鉴权：与阿里云官方文档样例一致；回拨 timestamp 使过期时间 = now + ttl", () => {
  const signed = signCdnTypeA("http://cdn.example.com/video/standard/1K.html", "aliyuncdnexp1234", 1444435200, "0", "0");
  assert.equal(new URL(signed).searchParams.get("auth_key"), "1444435200-0-0-80cd3862d699b7118eed99103f2a3a4f");

  const now = new Date("2026-12-20T00:00:00Z");
  const sv = signedVideoUrl("providers/p1/videos/a.mp4", 600, now);
  assert.ok(sv);
  const ts = Number(new URL(sv.url).searchParams.get("auth_key")!.split("-")[0]);
  assert.equal(ts + 1800, Math.floor(now.getTime() / 1000) + 600);
  assert.ok(sv.url.startsWith("https://media.example.com/providers/p1/videos/a.mp4?auth_key="));
});

test("Demo 本地视频：public/ 下存在的文件返回站内路径，不存在或路径不安全返回 null", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "yb-public-"));
  try {
    mkdirSync(path.join(dir, "providers/p1/videos"), { recursive: true });
    writeFileSync(path.join(dir, "providers/p1/videos/a.mp4"), "x");
    assert.equal(localDemoVideoUrl("providers/p1/videos/a.mp4", dir), "/providers/p1/videos/a.mp4");
    assert.equal(localDemoVideoUrl("/providers/p1/videos/a.mp4", dir), "/providers/p1/videos/a.mp4");
    assert.equal(localDemoVideoUrl("providers/p1/videos/missing.mp4", dir), null, "文件不存在 → 降级");
    assert.equal(localDemoVideoUrl("../etc/passwd", dir), null, "路径穿越");
    assert.equal(localDemoVideoUrl("providers/p1/videos/../../../x", dir), null);
    assert.equal(localDemoVideoUrl("providers/p1/videos/a b.mp4", dir), null, "非法字符");
    assert.equal(localDemoVideoUrl("", dir), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("视频入口收敛：非 DEMO 模式只接受本商户私有前缀，禁止 hlsUrl 外链", () => {
  const ok = [{ type: "VIDEO" as const, storageKey: "providers/p1/videos/a.mp4" }];
  assert.doesNotThrow(() => assertVideoStorageKeys("p1", ok, false));
  assert.throws(() => assertVideoStorageKeys("p1", [{ type: "VIDEO", storageKey: "https://evil.example.com/a.mp4" }], false));
  assert.throws(() => assertVideoStorageKeys("p1", [{ type: "VIDEO", storageKey: "providers/p2/videos/a.mp4" }], false));
  assert.throws(() => assertVideoStorageKeys("p1", [{ type: "VIDEO", storageKey: "providers/p1/videos/../../p2/a.mp4" }], false));
  assert.throws(() => assertVideoStorageKeys("p1", [{ ...ok[0], hlsUrl: "https://x.example.com/a.m3u8" }], false));
  assert.doesNotThrow(() => assertVideoStorageKeys("p1", [{ type: "IMAGE", storageKey: "https://img.example.com/a.jpg" }], false));
  assert.doesNotThrow(() => assertVideoStorageKeys("p1", [{ type: "VIDEO", storageKey: "https://demo.example.com/a.mp4" }], true));
});

test("clientIp：只信任 X-Real-IP，伪造 X-Forwarded-For 无效", () => {
  const spoofed = new Request("http://x", { headers: { "x-forwarded-for": "1.2.3.4, 9.9.9.9" } });
  assert.equal(clientIp(spoofed), "local");
  const real = new Request("http://x", { headers: { "x-forwarded-for": "1.2.3.4", "x-real-ip": "9.9.9.9" } });
  assert.equal(clientIp(real), "9.9.9.9");
});

test("微信安全模式：加解密往返、msg_signature 校验、appid 防重放", () => {
  const aesKey = "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG";
  const xml = "<xml><ToUserName><![CDATA[gh_1]]></ToUserName><Content><![CDATA[你好]]></Content></xml>";
  const enc = encryptWechatMessage(xml, aesKey, "wxAPPID");
  assert.equal(decryptWechatMessage(enc, aesKey, "wxAPPID"), xml);
  assert.throws(() => decryptWechatMessage(enc, aesKey, "wxOTHER"));

  const sig = msgSignature("tok", "1700000000", "n1", enc);
  assert.equal(verifyMsgSignature("tok", "1700000000", "n1", enc, sig), true);
  assert.equal(verifyMsgSignature("tok", "1700000000", "n2", enc, sig), false);

  const reply = buildEncryptedReply(xml, { token: "tok", encodingAesKey: aesKey, appId: "wxAPPID", timestamp: "1700000001", nonce: "n9" });
  const replyEnc = reply.match(/<Encrypt><!\[CDATA\[(.*?)\]\]><\/Encrypt>/)![1];
  const replySig = reply.match(/<MsgSignature><!\[CDATA\[(.*?)\]\]><\/MsgSignature>/)![1];
  assert.equal(verifyMsgSignature("tok", "1700000001", "n9", replyEnc, replySig), true);
  assert.equal(decryptWechatMessage(replyEnc, aesKey, "wxAPPID"), xml);
});

test("阿里云 RPC 签名：RFC3986 编码与确定性签名", () => {
  assert.equal(aliyunPercentEncode("a b*~/"), "a%20b%2A~%2F");
  const q1 = signAliyunRpc({ B: "2", A: "1 x" }, "secret");
  const q2 = signAliyunRpc({ A: "1 x", B: "2" }, "secret");
  assert.equal(q1, q2);
  assert.match(q1, /^A=1%20x&B=2&Signature=/);
});

test("对账与到期提醒：仅实际明显大于估算时告警；提醒节点", () => {
  assert.equal(evaluateReconcile(10_000, 12_000).alert, false);
  assert.equal(evaluateReconcile(10_000, 15_000).alert, true);
  assert.equal(evaluateReconcile(0, 500).alert, false, "1GB 容差内不告警");
  assert.equal(evaluateReconcile(0, 2000).alert, true);
  assert.ok(planReminderText(7, "店"));
  assert.equal(planReminderText(5, "店"), null);
  assert.match(planReminderText(-7, "店")!.title, /暂停/);
});

const PROVIDER = "provider-yintan-haian";

async function withProviderPlan<T>(data: { planOverrides?: object; planExpiresAt?: Date | null }, fn: () => Promise<T>): Promise<T> {
  const before = await db.provider.findUniqueOrThrow({ where: { id: PROVIDER }, select: { planOverrides: true, planExpiresAt: true } });
  await db.provider.update({ where: { id: PROVIDER }, data: { planOverrides: data.planOverrides ?? {}, planExpiresAt: data.planExpiresAt ?? null } });
  try {
    return await fn();
  } finally {
    await db.provider.update({
      where: { id: PROVIDER },
      data: { planOverrides: before.planOverrides ?? {}, planExpiresAt: before.planExpiresAt },
    });
  }
}

test("播放签发（DB）：去重不重复计费、超额回退降级、LAPSED 降级", async () => {
  const media = await db.propertyMedia.findFirst({
    where: { providerId: PROVIDER, type: "VIDEO", moderationStatus: "APPROVED", property: { active: true } },
    select: { id: true, durationSec: true },
  });
  assert.ok(media, "需要先执行 npm run db:seed:rental");
  const bucket = videoMonthBucket(PROVIDER);
  const userA = `plan-test-a-${Date.now()}`;
  const userB = `plan-test-b-${Date.now()}`;
  const cleanup = () => db.quotaCounter.deleteMany({ where: { key: { in: [bucket, `vdedup:${userA}:${media.id}`, `vdedup:${userB}:${media.id}`] } } });
  await cleanup();
  const mb = estimateVideoMb(media.durationSec, 3400);

  try {
    await withProviderPlan({ planOverrides: { videoMbMonth: mb } }, async () => {
      const r1 = await requestVideoPlay({ mediaId: media.id, userId: userA, ip: "10.0.0.1" });
      assert.equal(r1.status, "ok");
      assert.equal(r1.status === "ok" && r1.billedMb, mb);
      assert.match(r1.status === "ok" ? r1.url : "", /auth_key=/);

      const r2 = await requestVideoPlay({ mediaId: media.id, userId: userA, ip: "10.0.0.1" });
      assert.equal(r2.status === "ok" && r2.billedMb, 0, "2 小时内重复播放不重复计费");

      const r3 = await requestVideoPlay({ mediaId: media.id, userId: userB, ip: "10.0.0.2" });
      assert.deepEqual(r3.status === "fallback" && r3.reason, "quota_exceeded");
      const row = await db.quotaCounter.findUniqueOrThrow({ where: { key: bucket } });
      assert.equal(row.count, mb, "超额拒绝后估算量被退回");
      const dedupB = await db.quotaCounter.findUnique({ where: { key: `vdedup:${userB}:${media.id}` } });
      assert.equal(dedupB, null, "超额时撤销去重标记，避免重试白嫖");
    });

    await withProviderPlan({ planExpiresAt: new Date(Date.now() - 8 * DAY) }, async () => {
      const r = await requestVideoPlay({ mediaId: media.id, userId: userA, ip: "10.0.0.1" });
      assert.equal(r.status === "fallback" && r.reason, "plan_lapsed");
    });
  } finally {
    await cleanup();
  }
});

test("导入额度（DB）：并发两笔各新增 1 套、仅剩 1 个名额时只成功 1 笔", async () => {
  const active = await db.property.count({ where: { providerId: PROVIDER, active: true } });
  const stamp = Date.now();
  const mk = (i: number) => ({
    properties: [
      {
        id: `prop-plan-test-${stamp}-${i}`,
        providerId: PROVIDER,
        districtId: "dist-yintan-west",
        communityId: "comm-haijing-huayuan",
        title: `额度并发测试房源 ${i}`,
        layout: "2室1厅1卫",
        areaSqm: 80,
        description: "套餐额度并发测试",
        coverPosterKey: "rental/posters/hj-2b-warm.svg",
        saleEnabled: true,
        saleConfig: { listPriceWan: 20, unitPricePerSqm: 2500, propertyRights: "70年大产权", negotiable: true },
      },
    ],
  });
  const noEmbed = async (texts: readonly string[]) => texts.map(() => [] as number[]);

  try {
    await withProviderPlan({ planOverrides: { activeProperties: active + 1 } }, async () => {
      const results = await Promise.allSettled([importRentalBundle(mk(1), { embedder: noEmbed }), importRentalBundle(mk(2), { embedder: noEmbed })]);
      const ok = results.filter((r) => r.status === "fulfilled");
      const rejected = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
      assert.equal(ok.length, 1);
      assert.equal(rejected.length, 1);
      assert.ok(rejected[0].reason instanceof PlanLimitError);
      assert.equal(await db.property.count({ where: { providerId: PROVIDER, active: true } }), active + 1);
    });
  } finally {
    await db.property.deleteMany({ where: { id: { startsWith: `prop-plan-test-${stamp}` } } });
  }
});

test.after(async () => {
  await db.$disconnect();
});
