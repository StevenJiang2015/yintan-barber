import "dotenv/config";
import assert from "node:assert/strict";
import test from "node:test";
import { db } from "@/core/db";
import { todaySh } from "@/core/time";
import { createRentalBlock, listRentalBlocks } from "@/scenes/rental/domain/availability";
import { addIsoDays } from "@/scenes/rental/domain/config";
import { publishListingDraft } from "@/scenes/rental/domain/draft-publish";
import { listMerchantProperties } from "@/scenes/rental/domain/merchant-properties";

function uid(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

test("staff isolation: drafts, properties (incl. publish ownership), and rental blocks", async () => {
  const providerId = uid("prov_iso");
  const ownerUserId = uid("usr_owner");
  const staffAUserId = uid("usr_stfa");
  const staffBUserId = uid("usr_stfb");
  const cityId = uid("city_iso");
  const districtId = uid("dist_iso");
  const communityId = uid("comm_iso");
  const legacyPropertyId = uid("prop_legacy");
  const legacyUnitId = uid("unit_legacy");
  const draftAId = uid("drf_a");
  const draftBId = uid("drf_b");

  const createdPropertyIds: string[] = [legacyPropertyId, `prop_drf_${draftAId}`, `prop_drf_${draftBId}`];

  try {
    await db.city.create({
      data: {
        id: cityId,
        name: "隔离测试城",
        active: true,
      },
    });
    await db.district.create({
      data: {
        id: districtId,
        cityId,
        name: "测试片区",
        summary: "",
      },
    });
    await db.community.create({
      data: {
        id: communityId,
        cityId,
        districtId,
        name: "测试小区",
        address: "测试路 1 号",
        lat: 36.8,
        lng: 121.5,
      },
    });

    await db.provider.create({
      data: {
        id: providerId,
        sceneId: "rental",
        cityId,
        name: "隔离测试门店",
        plan: "TEAM",
      },
    });

    await db.user.createMany({
      data: [
        { id: ownerUserId, nickname: "店长" },
        { id: staffAUserId, nickname: "顾问A" },
        { id: staffBUserId, nickname: "顾问B" },
      ],
    });

    const [ownerMember, staffAMember, staffBMember] = await Promise.all([
      db.providerMember.create({ data: { providerId, userId: ownerUserId, role: "OWNER" } }),
      db.providerMember.create({ data: { providerId, userId: staffAUserId, role: "STAFF" } }),
      db.providerMember.create({ data: { providerId, userId: staffBUserId, role: "STAFF" } }),
    ]);

    // 遗留房源（createdByMemberId = null）及其套间
    await db.property.create({
      data: {
        id: legacyPropertyId,
        providerId,
        cityId,
        districtId,
        communityId,
        title: "遗留全店房源",
        layout: "2室1厅",
        areaSqm: 80,
        description: "遗留房源描述",
        coverPosterKey: "rental/posters/hj-2b-warm.svg",
        saleEnabled: true,
        saleConfig: { listPriceWan: 80, unitPricePerSqm: 10000, propertyRights: "70年大产权", negotiable: true },
        rentEnabled: true,
        rentConfig: { baseDailyCents: 30000, minStayDays: 2, depositCents: 50000 },
        active: true,
        createdByMemberId: null,
      },
    });
    await db.rentalUnit.create({
      data: {
        id: legacyUnitId,
        propertyId: legacyPropertyId,
        unitLabel: "遗留1号房",
        active: true,
      },
    });

    // 1. 草稿创建与按 createdByUserId 过滤
    const readyPayload = {
      communityId,
      title: "员工A海景两房",
      layout: "2室1厅",
      bedrooms: 2,
      areaSqm: 88,
      saleEnabled: true,
      saleConfig: { listPriceWan: 92, propertyRights: "70年大产权", negotiable: true },
      rentEnabled: true,
      rentConfig: { baseDailyCents: 36000, minStayDays: 2, depositCents: 50000 },
      missingFields: [],
    };
    await db.rentalListingDraft.createMany({
      data: [
        {
          id: draftAId,
          providerId,
          createdByUserId: staffAUserId,
          cityId,
          status: "READY",
          draftPayload: readyPayload,
        },
        {
          id: draftBId,
          providerId,
          createdByUserId: staffBUserId,
          cityId,
          status: "READY",
          draftPayload: { ...readyPayload, title: "员工B海景三房", layout: "3室1厅", bedrooms: 3 },
        },
      ],
    });

    const ownerDrafts = await db.rentalListingDraft.findMany({ where: { providerId }, select: { id: true } });
    const staffADrafts = await db.rentalListingDraft.findMany({
      where: { providerId, createdByUserId: staffAUserId },
      select: { id: true },
    });
    assert.equal(ownerDrafts.length, 2, "OWNER 应看到全店草稿");
    assert.deepEqual(
      staffADrafts.map((d) => d.id),
      [draftAId],
      "STAFF A 只应看到自己创建的草稿",
    );

    // 2. publishListingDraft 写入 Property.createdByMemberId：
    //    - STAFF A 自己发布 -> 归属 staffAMember.id
    //    - OWNER 代 STAFF B 发布 -> 仍归属草稿创建人 staffBMember.id
    const mockEmbedder = async (texts: readonly string[]) => texts.map(() => [0.1, 0.2, 0.3]);
    const pubA = await publishListingDraft({
      draftId: draftAId,
      providerId,
      userId: staffAUserId,
      memberId: staffAMember.id,
      embedder: mockEmbedder,
    });
    const pubB = await publishListingDraft({
      draftId: draftBId,
      providerId,
      userId: ownerUserId,
      memberId: ownerMember.id,
      embedder: mockEmbedder,
    });

    const propA = await db.property.findUnique({ where: { id: pubA.propertyId }, select: { createdByMemberId: true } });
    const propB = await db.property.findUnique({ where: { id: pubB.propertyId }, select: { createdByMemberId: true } });
    assert.equal(propA?.createdByMemberId, staffAMember.id, "STAFF A 发布的房源应归属 STAFF A");
    assert.equal(propB?.createdByMemberId, staffBMember.id, "OWNER 代发的 STAFF B 草稿应保留 STAFF B 归属");

    // 3. listMerchantProperties 按 createdByMemberId 隔离，OWNER 看全店（含遗留 null）
    const ownerProps = await listMerchantProperties(providerId);
    const staffAProps = await listMerchantProperties(providerId, { createdByMemberId: staffAMember.id });
    const staffBProps = await listMerchantProperties(providerId, { createdByMemberId: staffBMember.id });
    assert.equal(ownerProps.length, 3, "OWNER 应看到全店 3 套房源（含遗留）");
    assert.deepEqual(
      staffAProps.map((p) => p.id),
      [pubA.propertyId],
      "STAFF A 只应看到自己名下房源",
    );
    assert.deepEqual(
      staffBProps.map((p) => p.id),
      [pubB.propertyId],
      "STAFF B 只应看到自己名下房源",
    );

    // 4. RentalBlock：createRentalBlock 落库 createdByMemberId；
    //    listRentalBlocks 的 units[] 全店可见，blocks[] 按 createdByMemberId 隔离
    const baseDay = todaySh();
    const blockLegacy = await createRentalBlock({
      providerId,
      unitId: legacyUnitId,
      startDate: addIsoDays(baseDay, 2),
      endDate: addIsoDays(baseDay, 4),
      reason: "遗留锁档",
    });
    const blockA = await createRentalBlock({
      providerId,
      unitId: legacyUnitId,
      startDate: addIsoDays(baseDay, 5),
      endDate: addIsoDays(baseDay, 7),
      reason: "顾问A锁档",
      createdByMemberId: staffAMember.id,
    });
    const blockB = await createRentalBlock({
      providerId,
      unitId: legacyUnitId,
      startDate: addIsoDays(baseDay, 8),
      endDate: addIsoDays(baseDay, 10),
      reason: "顾问B锁档",
      createdByMemberId: staffBMember.id,
    });

    const ownerBlocksView = await listRentalBlocks(providerId);
    const staffABlocksView = await listRentalBlocks(providerId, { createdByMemberId: staffAMember.id });
    const staffBBlocksView = await listRentalBlocks(providerId, { createdByMemberId: staffBMember.id });

    assert.equal(ownerBlocksView.units.length, 3, "全店可租套间应为 3 套");
    assert.equal(staffABlocksView.units.length, 3, "STAFF A 的锁档下拉框 units[] 仍应全店可见");
    assert.equal(staffBBlocksView.units.length, 3, "STAFF B 的锁档下拉框 units[] 仍应全店可见");

    assert.deepEqual(
      ownerBlocksView.blocks.map((b) => b.id),
      [blockLegacy.id, blockA.id, blockB.id],
      "OWNER 应看到全店 3 条锁档（含遗留）",
    );
    assert.deepEqual(
      staffABlocksView.blocks.map((b) => b.id),
      [blockA.id],
      "STAFF A 只应看到自己创建的锁档",
    );
    assert.deepEqual(
      staffBBlocksView.blocks.map((b) => b.id),
      [blockB.id],
      "STAFF B 只应看到自己创建的锁档",
    );
  } finally {
    await db.rentalBlock.deleteMany({ where: { providerId } });
    await db.propertyMedia.deleteMany({ where: { propertyId: { in: createdPropertyIds } } });
    await db.rentalUnit.deleteMany({ where: { propertyId: { in: createdPropertyIds } } });
    await db.rentalListingDraft.deleteMany({ where: { providerId } });
    await db.property.deleteMany({ where: { providerId } });
    await db.auditLog.deleteMany({ where: { providerId } });
    await db.providerMember.deleteMany({ where: { providerId } });
    await db.provider.deleteMany({ where: { id: providerId } });
    await db.community.deleteMany({ where: { id: communityId } });
    await db.district.deleteMany({ where: { id: districtId } });
    await db.city.deleteMany({ where: { id: cityId } });
    await db.user.deleteMany({ where: { id: { in: [ownerUserId, staffAUserId, staffBUserId] } } });
  }
});
