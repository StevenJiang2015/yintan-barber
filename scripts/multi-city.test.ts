import "dotenv/config";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

process.env.DATABASE_URL ||= "postgresql://postgres:postgres@localhost:54329/yintan";
process.env.SESSION_SECRET ||= "test-session-secret-0123456789abcdef";
process.env.TOKEN_SECRET ||= "test-token-secret-0123456789abcdef01";
process.env.CRON_SECRET ||= "test-cron-secret";
process.env.LLM_MODE = "mock";
process.env.DEMO_MODE = "true";

import { db } from "../src/core/db";
import { HttpError } from "../src/core/http";
import {
  buildRentalBootstrapData,
  rentalScene,
  resolveEffectiveRentalCity,
  resolveRentalScope,
} from "../src/scenes/rental";
import { queryRentalListings } from "../src/scenes/rental/domain/discovery";
import { publishListingDraft } from "../src/scenes/rental/domain/draft-publish";
import { parseGeoBundle, syncGeoBundle } from "../src/scenes/rental/domain/geo-sync";
import { importRentalBundle } from "../src/scenes/rental/domain/import";

const TEST_CITY = "test-beihai-mc";
const TEST_DIST_A = "dist-test-mc-a";
const TEST_DIST_B = "dist-test-mc-b";
const TEST_COMM_A = "comm-test-mc-a";
const TEST_COMM_B = "comm-test-mc-b";
const TEST_PROV_1 = "prov-test-mc-1";
const TEST_PROV_2 = "prov-test-mc-2";
const TEST_PROP_1 = "prop-test-mc-1";
const TEST_PROP_2 = "prop-test-mc-2";
const TEST_USER = "user-test-mc";

async function cleanup() {
  await db.rentalListingDraft.deleteMany({ where: { providerId: { in: [TEST_PROV_1, TEST_PROV_2] } } });
  await db.propertyMedia.deleteMany({ where: { providerId: { in: [TEST_PROV_1, TEST_PROV_2] } } });
  await db.rentalUnit.deleteMany({ where: { propertyId: { in: [TEST_PROP_1, TEST_PROP_2] } } });
  await db.property.deleteMany({ where: { id: { in: [TEST_PROP_1, TEST_PROP_2] } } });
  await db.viewingStaff.deleteMany({ where: { providerId: { in: [TEST_PROV_1, TEST_PROV_2] } } });
  await db.provider.deleteMany({ where: { id: { in: [TEST_PROV_1, TEST_PROV_2] } } });
  await db.community.deleteMany({ where: { id: { in: [TEST_COMM_A, TEST_COMM_B] } } });
  await db.district.deleteMany({ where: { id: { in: [TEST_DIST_A, TEST_DIST_B] } } });
  await db.city.deleteMany({ where: { id: TEST_CITY } });
  await db.user.deleteMany({ where: { id: TEST_USER } });
}

test("parseGeoBundle: data/geo/yintan.json 合法且强校验文件名/重复 ID/片区归属", () => {
  const yintanPath = path.resolve(process.cwd(), "data/geo/yintan.json");
  const raw = JSON.parse(readFileSync(yintanPath, "utf8"));
  const parsed = parseGeoBundle(raw, "yintan");
  assert.equal(parsed.city.id, "yintan");
  assert.equal(parsed.districts.length, 3);
  assert.equal(parsed.communities.length, 6);

  // 文件名与 city.id 不一致
  assert.throws(() => parseGeoBundle(raw, "beihai"), /城市 ID 与文件名不一致/);

  // 重复片区 ID
  assert.throws(
    () =>
      parseGeoBundle({
        city: { id: "demo", name: "演示城" },
        districts: [
          { id: "d1", name: "片区1" },
          { id: "d1", name: "片区2" },
        ],
        communities: [],
      }),
    /片区 ID 重复/,
  );

  // 小区引用不存在的片区
  assert.throws(
    () =>
      parseGeoBundle({
        city: { id: "demo", name: "演示城" },
        districts: [{ id: "d1", name: "片区1" }],
        communities: [{ id: "c1", districtId: "d-missing", name: "小区1", lat: 21.4, lng: 109.1 }],
      }),
    /引用的片区不存在于本文件/,
  );
});

test("多城市同步、权威城市推导、同城跨片区与跨城强隔离", async () => {
  await cleanup();
  try {
    // 1. 同步临时城市（含 2 个片区、2 个小区），验证幂等重跑
    const bundle = parseGeoBundle(
      {
        city: { id: TEST_CITY, name: "北海测试城", active: true },
        districts: [
          { id: TEST_DIST_A, name: "银滩片区", sort: 1 },
          { id: TEST_DIST_B, name: "金海湾片区", sort: 2 },
        ],
        communities: [
          { id: TEST_COMM_A, districtId: TEST_DIST_A, name: "测试海韵苑", lat: 21.41, lng: 109.12 },
          { id: TEST_COMM_B, districtId: TEST_DIST_B, name: "测试金湾府", lat: 21.45, lng: 109.18 },
        ],
      },
      TEST_CITY,
    );

    const firstSync = await syncGeoBundle(bundle);
    assert.equal(firstSync.districtsUpserted, 2);
    assert.equal(firstSync.communitiesUpserted, 2);

    const secondSync = await syncGeoBundle(bundle);
    assert.equal(secondSync.cityId, TEST_CITY);

    // 跨城 ID 冲突拦截（企图把 yintan 已有片区写到 TEST_CITY）
    await assert.rejects(
      () =>
        syncGeoBundle(
          parseGeoBundle({
            city: { id: TEST_CITY, name: "北海测试城" },
            districts: [{ id: "dist-yintan-west", name: "伪造冲突片区" }],
            communities: [],
          }),
        ),
      /禁止跨城覆盖片区 ID/,
    );

    // 2. 创建测试用户 + 同城两家商户
    const user = await db.user.create({ data: { id: TEST_USER } });
    await db.provider.createMany({
      data: [
        { id: TEST_PROV_1, sceneId: "rental", cityId: TEST_CITY, name: "北海一号店", status: "ACTIVE" },
        { id: TEST_PROV_2, sceneId: "rental", cityId: TEST_CITY, name: "北海二号店", status: "ACTIVE" },
      ],
    });

    // 3. 验证底层导入拦截：跨城商户发房 & 小区片区错配
    await assert.rejects(
      () =>
        importRentalBundle({
          properties: [
            {
              id: TEST_PROP_1,
              providerId: TEST_PROV_1,
              cityId: "yintan",
              districtId: "dist-yintan-west",
              communityId: "comm-haijing-huayuan",
              title: "跨城错误房源",
              layout: "2室1厅1卫",
              areaSqm: 80,
              description: "测试跨城拦截",
              coverPosterKey: "rental/posters/hj-2b-warm.svg",
              saleEnabled: true,
              saleConfig: { listPriceWan: 30, unitPricePerSqm: 3750, propertyRights: "70年大产权" },
            },
          ],
        }),
      /与商户所属城市/,
    );

    await assert.rejects(
      () =>
        importRentalBundle({
          properties: [
            {
              id: TEST_PROP_1,
              providerId: TEST_PROV_1,
              cityId: TEST_CITY,
              districtId: TEST_DIST_B, // 与 comm A 归属片区不符
              communityId: TEST_COMM_A,
              title: "片区错配房源",
              layout: "2室1厅1卫",
              areaSqm: 80,
              description: "测试片区错配拦截",
              coverPosterKey: "rental/posters/hj-2b-warm.svg",
              saleEnabled: true,
              saleConfig: { listPriceWan: 30, unitPricePerSqm: 3750, propertyRights: "70年大产权" },
            },
          ],
        }),
      /归属片区/,
    );

    // 4. 同城同一商户可跨片区发布本城房源（商户1发片区B，商户2发片区A）
    await importRentalBundle({
      properties: [
        {
          id: TEST_PROP_1,
          providerId: TEST_PROV_1,
          cityId: TEST_CITY,
          districtId: TEST_DIST_B,
          communityId: TEST_COMM_B,
          title: "北海一号店金湾府两居",
          layout: "2室1厅1卫",
          areaSqm: 88,
          description: "测试同城跨片区发房",
          coverPosterKey: "rental/posters/hj-2b-warm.svg",
          saleEnabled: true,
          saleConfig: { listPriceWan: 48, unitPricePerSqm: 5454, propertyRights: "70年大产权" },
        },
        {
          id: TEST_PROP_2,
          providerId: TEST_PROV_2,
          cityId: TEST_CITY,
          districtId: TEST_DIST_A,
          communityId: TEST_COMM_A,
          title: "北海二号店海韵苑一居",
          layout: "1室1厅1卫",
          areaSqm: 45,
          description: "测试同城他店隔离",
          coverPosterKey: "rental/posters/hj-2b-warm.svg",
          saleEnabled: true,
          saleConfig: { listPriceWan: 26, unitPricePerSqm: 5777, propertyRights: "70年大产权" },
        },
      ],
    });

    // 5. 私域态只传 ?p=<id>（不传 &city=）以及误传 &city=yintan 时，均强制推导为 TEST_CITY 且 scopeKey 保持不变
    const scopeNoCity = resolveRentalScope({ p: TEST_PROV_1 });
    assert.equal(scopeNoCity.scopeKey, `provider:${TEST_PROV_1}`);
    const boot1 = await buildRentalBootstrapData(user, scopeNoCity);
    assert.equal(boot1.city.id, TEST_CITY);
    assert.equal(boot1.city.name, "北海测试城");
    assert.equal(boot1.totalProperties, 1);
    assert.equal(boot1.featured[0]?.id, TEST_PROP_1);

    const scopeWrongCity = resolveRentalScope({ p: TEST_PROV_1, city: "yintan" });
    assert.equal(scopeWrongCity.scopeKey, `provider:${TEST_PROV_1}`);
    const ctx = await rentalScene.loadContext(user, {}, scopeWrongCity);
    assert.equal(ctx.cityId, TEST_CITY);
    assert.equal(ctx.cityName, "北海测试城");

    // 聚合态可看到同城两店房源，私域态各自严格隔离
    const aggListings = await queryRentalListings({ cityId: TEST_CITY, intent: "ALL" });
    assert.equal(aggListings.total, 2);

    // 6. 草稿发布拦截：草稿城市与商户城市不一致时抛 400 bad_city
    const badDraft = await db.rentalListingDraft.create({
      data: {
        providerId: TEST_PROV_1,
        createdByUserId: TEST_USER,
        cityId: "yintan",
        status: "READY",
        draftPayload: {},
      },
    });
    await assert.rejects(
      () => publishListingDraft({ draftId: badDraft.id, providerId: TEST_PROV_1, userId: TEST_USER }),
      (err: unknown) => err instanceof HttpError && err.status === 400 && err.code === "bad_city",
    );

    // 7. 查无城市记录时不再硬编码回退“乳山银滩”
    const unknownRes = await resolveEffectiveRentalCity(resolveRentalScope({ city: "nonexistent-city" }), null);
    assert.equal(unknownRes.cityId, "nonexistent-city");
    assert.equal(unknownRes.cityRow, null);
    const unknownListings = await queryRentalListings({ cityId: "nonexistent-city", intent: "ALL" });
    assert.equal(unknownListings.city.name, "nonexistent-city");
    assert.equal(unknownListings.total, 0);
  } finally {
    await cleanup();
  }
});
