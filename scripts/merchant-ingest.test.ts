import "dotenv/config";
import assert from "node:assert/strict";
import test from "node:test";

process.env.DATABASE_URL ||= "postgresql://postgres:postgres@localhost:54329/yintan";
process.env.SESSION_SECRET ||= "test-session-secret-0123456789abcdef";
process.env.TOKEN_SECRET ||= "test-token-secret-0123456789abcdef01";
process.env.CRON_SECRET ||= "test-cron-secret";
process.env.LLM_MODE = "mock";
process.env.DEMO_MODE = "true";
process.env.OSS_REGION = "oss-cn-qingdao";
process.env.OSS_BUCKET = "yintan-video-test";
process.env.OSS_IMAGE_BUCKET = "yintan-img-test";
process.env.OSS_ACCESS_KEY_ID = "test-ak";
process.env.OSS_ACCESS_KEY_SECRET = "test-sk";

import { db } from "../src/core/db";
import { HttpError } from "../src/core/http";
import { signedVideoUrl, signOssGetUrl, signOssPostPolicy } from "../src/core/media";
import { discoverProperties, DEFAULT_CITY_ID } from "../src/scenes/rental/domain/discovery";
import {
  buildKeyframeOffsetsMs,
  computeMissingFields,
  countMeaningfulChars,
  extractDraftByRules,
  extractListingDraft,
} from "../src/scenes/rental/domain/draft-extract";
import { publishListingDraft } from "../src/scenes/rental/domain/draft-publish";
import {
  buildPropertySearchText,
  findTranscriptMatchSnippet,
  sanitizeTranscriptForSearch,
  toRentalMediaItems,
} from "../src/scenes/rental/domain/media";
import { quickUpdateMerchantProperty } from "../src/scenes/rental/domain/merchant-properties";
import { getMerchantOverview } from "../src/scenes/rental/domain/overview";
import { createViewingStaff, updateViewingStaff } from "../src/scenes/rental/domain/staff";

const PROVIDER = "provider-yintan-haian";
const DAY = 24 * 3600 * 1000;

async function withProviderPlan<T>(
  data: { planOverrides?: object; planExpiresAt?: Date | null },
  fn: () => Promise<T>,
): Promise<T> {
  const before = await db.provider.findUniqueOrThrow({
    where: { id: PROVIDER },
    select: { planOverrides: true, planExpiresAt: true },
  });
  await db.provider.update({
    where: { id: PROVIDER },
    data: { planOverrides: data.planOverrides ?? {}, planExpiresAt: data.planExpiresAt ?? null },
  });
  try {
    return await fn();
  } finally {
    await db.provider.update({
      where: { id: PROVIDER },
      data: { planOverrides: before.planOverrides ?? {}, planExpiresAt: before.planExpiresAt },
    });
  }
}

test("1. OSS PostPolicy 与私有读临时 GET 签名（区分视频/图片 Bucket + x-oss-process）", () => {
  const now = new Date("2026-12-21T00:00:00Z");
  const postVideo = signOssPostPolicy({
    kind: "video",
    objectKey: "providers/p1/videos/202612/a.mp4",
    mimeType: "video/mp4",
    maxBytes: 100 * 1024 * 1024,
    now,
  });
  assert.ok(postVideo);
  assert.equal(postVideo.url, "https://yintan-video-test.oss-cn-qingdao.aliyuncs.com");
  assert.equal(postVideo.fields.key, "providers/p1/videos/202612/a.mp4");
  const decodedPolicy = JSON.parse(Buffer.from(postVideo.fields.policy, "base64").toString("utf8"));
  assert.equal(decodedPolicy.conditions[0].bucket, "yintan-video-test");
  assert.deepEqual(decodedPolicy.conditions[4], ["content-length-range", 1, 100 * 1024 * 1024]);

  const postImg = signOssPostPolicy({
    kind: "image",
    objectKey: "providers/p1/posters/202612/a.jpg",
    mimeType: "image/jpeg",
    maxBytes: 10 * 1024 * 1024,
    now,
  });
  assert.ok(postImg);
  assert.equal(postImg.url, "https://yintan-img-test.oss-cn-qingdao.aliyuncs.com");

  const getSnap = signOssGetUrl({
    objectKey: "providers/p1/videos/202612/a.mp4",
    kind: "video",
    ttlSec: 900,
    process: "video/snapshot,t_5000,f_jpg,w_750,m_fast",
    now,
  });
  assert.ok(getSnap);
  const parsed = new URL(getSnap);
  assert.equal(parsed.searchParams.get("OSSAccessKeyId"), "test-ak");
  assert.equal(parsed.searchParams.get("x-oss-process"), "video/snapshot,t_5000,f_jpg,w_750,m_fast");
  assert.ok(parsed.searchParams.get("Signature"));

  // 未配置 MEDIA_CDN_AUTH_KEY 时，signedVideoUrl 自动回退签发 OSS V1 临时只读 GET URL（复用 ttlSec）
  const fallbackSigned = signedVideoUrl("providers/p1/videos/202612/a.mp4", 900, now);
  assert.ok(fallbackSigned);
  const fbUrl = new URL(fallbackSigned.url);
  assert.equal(fbUrl.host, "yintan-video-test.oss-cn-qingdao.aliyuncs.com");
  assert.equal(fbUrl.pathname, "/providers/p1/videos/202612/a.mp4");
  assert.equal(fbUrl.searchParams.get("OSSAccessKeyId"), "test-ak");
  assert.equal(fbUrl.searchParams.get("Expires"), String(Math.floor(now.getTime() / 1000) + 900));
  assert.ok(fbUrl.searchParams.get("Signature"));
  assert.equal(fallbackSigned.expiresAt.toISOString(), new Date(now.getTime() + 900 * 1000).toISOString());
});

test("2. 规则抽取、缺失项计算与无声视频关键帧偏移（纯函数）", () => {
  const communities = [
    { id: "comm-haijing-huayuan", name: "海景花园", aliases: ["海景"], districtName: "西区" },
  ];
  const p = extractDraftByRules({
    text: "海景花园电梯两居82平，南北通透看海，急售24.8万，暑期日租220元",
    communities,
    hasVideo: true,
  });
  assert.equal(p.communityId, "comm-haijing-huayuan");
  assert.equal(p.bedrooms, 2);
  assert.equal(p.areaSqm, 82);
  assert.equal(p.saleEnabled, true);
  assert.equal(p.saleConfig?.listPriceWan, 24.8);
  assert.equal(p.rentEnabled, true);
  assert.equal(p.rentConfig?.baseDailyCents, 22000);
  assert.equal(p.missingFields.length, 0);
  assert.ok(p.mediaAiSummary && p.mediaAiSummary.length > 10);

  const missing = computeMissingFields({ saleEnabled: true, saleConfig: { listPriceWan: null } });
  assert.ok(missing.includes("communityId"));
  assert.ok(missing.includes("saleConfig.listPriceWan"));

  assert.equal(countMeaningfulChars("嗯，啊，那个……"), 0);
  assert.deepEqual(buildKeyframeOffsetsMs(100), [15000, 40000, 65000, 85000]);
});

test("3. 商户概览条（第 3 项）：聚合套餐、在架房源、顾问、视频与草稿数", async () => {
  const ov = await getMerchantOverview(PROVIDER);
  assert.ok(ov);
  assert.equal(ov.providerId, PROVIDER);
  assert.ok(ov.activeProperties >= 1);
  assert.ok(ov.activeStaff >= 1);
  assert.ok(ov.videoLimitMb >= 20 * 1024);
  assert.ok(ov.aiCompareLimitDay >= 200);
});

test("4. 顾问管理（第 4 项）：新增与重新启用强制校验 staff 上限与 LAPSED", async () => {
  const beforeActive = await db.viewingStaff.count({ where: { providerId: PROVIDER, active: true } });
  const createdIds: string[] = [];

  try {
    await withProviderPlan({ planOverrides: { staff: beforeActive + 1 } }, async () => {
      const s1 = await createViewingStaff({
        providerId: PROVIDER,
        name: "测试顾问A",
        actorId: "test-owner",
      });
      createdIds.push(s1.id);
      assert.equal(s1.active, true);

      // 达到上限后再新增 → 409 plan_limit
      await assert.rejects(
        () => createViewingStaff({ providerId: PROVIDER, name: "测试顾问B", actorId: "test-owner" }),
        (err: unknown) => err instanceof HttpError && err.status === 409 && err.code === "plan_limit",
      );

      // 停用 s1 后可新增 s2；此时再重新启用 s1 必须被 409 拦截
      await updateViewingStaff({ staffId: s1.id, providerId: PROVIDER, patch: { active: false }, actorId: "test-owner" });
      const s2 = await createViewingStaff({ providerId: PROVIDER, name: "测试顾问B", actorId: "test-owner" });
      createdIds.push(s2.id);

      await assert.rejects(
        () => updateViewingStaff({ staffId: s1.id, providerId: PROVIDER, patch: { active: true }, actorId: "test-owner" }),
        (err: unknown) => err instanceof HttpError && err.status === 409 && err.code === "plan_limit",
      );
    });

    // LAPSED 状态下禁止新增顾问
    await withProviderPlan({ planExpiresAt: new Date(Date.now() - 10 * DAY) }, async () => {
      await assert.rejects(
        () => createViewingStaff({ providerId: PROVIDER, name: "过期顾问", actorId: "test-owner" }),
        (err: unknown) => err instanceof HttpError && err.status === 409 && err.code === "plan_lapsed",
      );
    });
  } finally {
    if (createdIds.length) {
      await db.viewingStaff.deleteMany({ where: { id: { in: createdIds } } });
    }
  }
});

test("5. AI 视频录房全链路（第 1 项）：ASR/VLM 兜底、废弃防回写、幂等发布、我的房源上下架额度校验", async () => {
  const stamp = Date.now();
  const draftIds: string[] = [];
  const propertyIds: string[] = [];

  try {
    // 5a. 无声视频触发 VLM_FALLBACK，并注入 LLM 抽取结果
    const vlmDraft = await db.rentalListingDraft.create({
      data: {
        providerId: PROVIDER,
        createdByUserId: "test-owner",
        cityId: "yintan",
        status: "QUEUED",
        videoKey: `providers/${PROVIDER}/videos/202612/silent-${stamp}.mp4`,
        posterKey: `providers/${PROVIDER}/posters/202612/silent-${stamp}.jpg`,
        videoDurationSec: 60,
        merchantNote: "海景花园精装电梯两居",
      },
    });
    draftIds.push(vlmDraft.id);

    let vlmCalled = false;
    const vlmRes = await extractListingDraft(vlmDraft.id, {
      signVideoGet: (k, proc) => `https://signed.example/${k}${proc ? `?p=${proc}` : ""}`,
      transcribe: async () => ({ text: "嗯啊", durationSec: 60, costMicroCny: 100 }),
      describeFrames: async (frames) => {
        vlmCalled = frames.length >= 3;
        return { text: "精装海景两居，85平米，阳台看海，挂牌26万", usage: { promptTokens: 10, cachedTokens: 0, completionTokens: 10 }, costMicroCny: 50 };
      },
      extractJson: async () => ({
        rawJson: {
          communityId: "comm-haijing-huayuan",
          title: "海景花园一线海景两居测试",
          layout: "2室1厅1卫",
          bedrooms: 2,
          areaSqm: 85,
          hasElevator: true,
          seaView: true,
          saleEnabled: true,
          saleConfig: { listPriceWan: 26, propertyRights: "70年大产权", negotiable: true },
          rentEnabled: true,
          rentConfig: { baseDailyCents: 24000, minStayDays: 2, depositCents: 50000 },
          mediaCaption: "海景花园实拍",
          mediaAiSummary: "南北通透精装海景电梯两居，采光充足，适合过冬与家庭旅居。",
          priceQuotes: ["挂牌26万"],
        },
        costMicroCny: 200,
      }),
    });
    assert.equal(vlmRes.status, "READY");
    assert.equal(vlmRes.extractionMode, "VLM_FALLBACK");
    assert.equal(vlmCalled, true);

    // 5b. 正式发布：写入 Property + PropertyMedia.aiSummary + hasVideo，重复发布幂等返回同一 propertyId
    const noEmbed = async (texts: readonly string[]) => texts.map(() => [] as number[]);
    const pub1 = await publishListingDraft({
      draftId: vlmDraft.id,
      providerId: PROVIDER,
      userId: "test-owner",
      embedder: noEmbed,
    });
    propertyIds.push(pub1.propertyId);
    assert.equal(pub1.alreadyPublished, false);

    const pub2 = await publishListingDraft({
      draftId: vlmDraft.id,
      providerId: PROVIDER,
      userId: "test-owner",
      embedder: noEmbed,
    });
    assert.equal(pub2.alreadyPublished, true);
    assert.equal(pub2.propertyId, pub1.propertyId);

    const createdProp = await db.property.findUniqueOrThrow({
      where: { id: pub1.propertyId },
      include: { media: true, units: true },
    });
    assert.equal(createdProp.hasVideo, true);
    assert.equal(createdProp.units.length, 1);
    assert.ok(createdProp.media.some((m) => m.type === "VIDEO" && m.aiSummary?.includes("南北通透")));

    // 5c. 我的房源：下架不占额，在上限=当前在架数时尝试重新上架必须 409 plan_limit
    const off = await quickUpdateMerchantProperty({
      propertyId: pub1.propertyId,
      providerId: PROVIDER,
      patch: { active: false },
      actorId: "test-owner",
    });
    assert.equal(off.active, false);

    const activeNow = await db.property.count({ where: { providerId: PROVIDER, active: true } });
    await withProviderPlan({ planOverrides: { activeProperties: activeNow } }, async () => {
      await assert.rejects(
        () =>
          quickUpdateMerchantProperty({
            propertyId: pub1.propertyId,
            providerId: PROVIDER,
            patch: { active: true },
            actorId: "test-owner",
          }),
        (err: unknown) => err instanceof HttpError && err.status === 409 && err.code === "plan_limit",
      );
    });

    // 5d. 废弃草稿后，延迟到达的 extractListingDraft 不得将其改回 READY
    const discarded = await db.rentalListingDraft.create({
      data: {
        providerId: PROVIDER,
        createdByUserId: "test-owner",
        cityId: "yintan",
        status: "DISCARDED",
        merchantNote: "应被忽略的废弃草稿",
      },
    });
    draftIds.push(discarded.id);
    const skipRes = await extractListingDraft(discarded.id);
    assert.equal(skipRes.status, "SKIPPED");
    const stillDiscarded = await db.rentalListingDraft.findUniqueOrThrow({ where: { id: discarded.id } });
    assert.equal(stillDiscarded.status, "DISCARDED");

    // 5e. 缺必填项直接发布 → 400 validation_failed
    const incomplete = await db.rentalListingDraft.create({
      data: {
        providerId: PROVIDER,
        createdByUserId: "test-owner",
        cityId: "yintan",
        status: "READY",
        draftPayload: { title: "未选小区房源", missingFields: ["communityId"] },
      },
    });
    draftIds.push(incomplete.id);
    await assert.rejects(
      () => publishListingDraft({ draftId: incomplete.id, providerId: PROVIDER, userId: "test-owner", embedder: noEmbed }),
      (err: unknown) => err instanceof HttpError && err.status === 400 && err.code === "validation_failed",
    );
  } finally {
    if (draftIds.length) await db.rentalListingDraft.deleteMany({ where: { id: { in: draftIds } } });
    if (propertyIds.length) await db.property.deleteMany({ where: { id: { in: propertyIds } } });
  }
});

test("6. 视频口播 transcript 脱敏、检索命中透出推荐理由与 skipEmbed 透传", async () => {
  // 6a. 纯函数：脱敏剔除价格/电话/联系方式/本地演示占位符，保留房源与生活配套细节
  const raw =
    "今天带大家看海景花园。阳台宽敞能晒被子，厨房配了洗碗机和烘干机，步行三分钟到早市。业主急售24.8万，夏天短租一天两百六，联系电话13800138000，加我微信看细节。";
  const cleaned = sanitizeTranscriptForSearch(raw);
  assert.ok(cleaned);
  assert.ok(cleaned.includes("阳台宽敞能晒被子"));
  assert.ok(cleaned.includes("配了洗碗机和烘干机"));
  assert.ok(cleaned.includes("步行三分钟到早市"));
  assert.ok(!cleaned.includes("24.8"));
  assert.ok(!cleaned.includes("两百六"));
  assert.ok(!cleaned.includes("13800138000"));
  assert.ok(!cleaned.includes("微信"));
  assert.equal(sanitizeTranscriptForSearch("（本地演示转写）海景花园两居"), null);

  // 6b. 纯函数：仅命中基础描述已有词时不产生重复噪声，命中口播独有细节时精准提取片段
  const baseTextLower = "海景花园 电梯两居 南北通透 海景 看海".toLowerCase();
  const media = [{ type: "VIDEO", transcript: cleaned }];
  assert.equal(findTranscriptMatchSnippet("海景 两居", media, baseTextLower), undefined);
  assert.equal(findTranscriptMatchSnippet("想找能晒被子的房子", media, baseTextLower), "阳台宽敞能晒被子");
  assert.equal(findTranscriptMatchSnippet("想找配了烘干机的房子", media, baseTextLower), "厨房配了洗碗机和烘干机");

  const searchText = buildPropertySearchText({
    title: "海景花园两居",
    subtitle: "",
    layout: "2室1厅1卫",
    floorInfo: "中楼层",
    orientation: "南北通透",
    hasElevator: true,
    seaView: true,
    amenities: [],
    highlights: [],
    description: "精装好房",
    community: { name: "海景花园", aliases: [], hasCentralHeating: true, tags: [] },
    district: { name: "西区" },
    media: [{ caption: "实拍", aiSummary: "采光好", transcript: cleaned }],
  });
  assert.ok(searchText.includes("洗碗机"));

  // 6c. 端到端：草稿上架写入脱敏 transcript → 前端卡片不下发 → discoverProperties 搜口播独有词精准命中
  const stamp = Date.now();
  let draftId: string | undefined;
  let propertyId: string | undefined;
  const noEmbed = async (texts: readonly string[]) => texts.map(() => [] as number[]);

  try {
    const draft = await db.rentalListingDraft.create({
      data: {
        providerId: PROVIDER,
        createdByUserId: "test-owner",
        cityId: DEFAULT_CITY_ID,
        status: "READY",
        videoKey: `providers/${PROVIDER}/videos/202612/transcript-${stamp}.mp4`,
        posterKey: `providers/${PROVIDER}/posters/202612/transcript-${stamp}.jpg`,
        videoDurationSec: 45,
        transcript:
          "进门左手边是独立衣帽间，阳台装了电动晾衣架和洗碗机，急售25万，电话13900139000。",
        draftPayload: {
          communityId: "comm-haijing-huayuan",
          title: `海景花园口播检索测试-${stamp}`,
          layout: "2室1厅1卫",
          bedrooms: 2,
          areaSqm: 82,
          hasElevator: true,
          seaView: true,
          saleEnabled: true,
          saleConfig: { listPriceWan: 25, propertyRights: "70年大产权", negotiable: true },
          rentEnabled: false,
          mediaCaption: "室内实拍",
          mediaAiSummary: "采光好、南北通透，适合家庭居住。",
          missingFields: [],
          uncertainFields: [],
          priceQuotes: ["急售25万"],
        },
      },
    });
    draftId = draft.id;

    const pub = await publishListingDraft({
      draftId: draft.id,
      providerId: PROVIDER,
      userId: "test-owner",
      embedder: noEmbed,
    });
    propertyId = pub.propertyId;

    const row = await db.property.findUniqueOrThrow({
      where: { id: propertyId },
      include: { media: true },
    });
    const videoMedia = row.media.find((m) => m.type === "VIDEO");
    assert.ok(videoMedia?.transcript?.includes("电动晾衣架"));
    assert.ok(!videoMedia?.transcript?.includes("25万"));
    assert.ok(!videoMedia?.transcript?.includes("13900139000"));

    // 前端媒体卡片不透传 transcript
    const safeCards = toRentalMediaItems(row.media, row.coverPosterKey);
    assert.equal("transcript" in safeCards[0], false);

    // 复合找房（skipEmbed=true）按仅存在于视频口播中的关键词精准排到首位并透出原因
    const found = await discoverProperties({
      cityId: DEFAULT_CITY_ID,
      scopeProviderId: PROVIDER,
      intent: "SALE",
      listingQuery: "电动晾衣架",
      limit: 3,
      skipEmbed: true,
    });
    assert.ok(found.items.length > 0);
    assert.equal(found.items[0].id, propertyId);
    assert.ok(found.items[0].matchReason?.includes("视频口播提及"));
    assert.ok(found.items[0].matchReason?.includes("电动晾衣架"));
  } finally {
    if (draftId) await db.rentalListingDraft.deleteMany({ where: { id: draftId } });
    if (propertyId) await db.property.deleteMany({ where: { id: propertyId } });
  }
});

test.after(async () => {
  await db.$disconnect();
});
