import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient, type Prisma } from "../src/generated/prisma/client";

// 幂等房产场景演示种子（可重复执行）：
// 1 个城市（乳山银滩）、3 个片区、4 个标准小区、2 家演示商户（各 1 名带看顾问）、
// 6 套差异化房源（1 纯售 / 2 纯租[含多套间] / 3 租售双挂，4 套带实拍视频元数据 + 2 套无视频）。
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });

const unsplash = (id: string) => `https://images.unsplash.com/photo-${id}?auto=format&fit=crop&w=750&q=80`;

const DEFAULT_STAFF_HOURS = Array.from({ length: 7 }, () => ["09:00", "18:00"]);

const STANDARD_RENT_DISCOUNTS = [
  { minDays: 7, rate: 0.9, label: "周租 7 天起 9 折" },
  { minDays: 30, rate: 0.72, label: "月租 30 天起 7.2 折" },
  { minDays: 90, rate: 0.62, label: "季租 90 天起 6.2 折" },
];

async function main() {
  // 1. 共享地理主表：City / District / Community
  await db.city.upsert({
    where: { id: "yintan" },
    create: { id: "yintan", name: "乳山银滩", active: true },
    update: { name: "乳山银滩", active: true },
  });

  const districts = [
    {
      id: "dist-yintan-west",
      cityId: "yintan",
      name: "银滩西区",
      summary: "常住人口最密、早市与银滩医院集中、核心小区通市政集中供暖，适合带老人过冬与长住",
      tags: ["集中供暖", "早市便利", "医院近", "冬季常住"],
      sort: 1,
    },
    {
      id: "dist-yintan-mid",
      cityId: "yintan",
      name: "银滩中区",
      summary: "福如东海与大拇指商圈核心，一线海景开阔，度假配套最全",
      tags: ["一线海景", "商圈核心", "沙滩优质"],
      sort: 2,
    },
    {
      id: "dist-yintan-east",
      cityId: "yintan",
      name: "银滩东区",
      summary: "滨海大道新盘与精装托管公寓集中，安静整洁、适合暑期度假与远程办公",
      tags: ["精装公寓", "安静整洁", "近海"],
      sort: 3,
    },
  ];
  for (const d of districts) {
    await db.district.upsert({ where: { id: d.id }, create: d, update: d });
  }

  const communities = [
    {
      id: "comm-haijing-huayuan",
      cityId: "yintan",
      districtId: "dist-yintan-west",
      name: "海景花园",
      aliases: ["银滩海景花园", "西区海景花园"],
      lat: 36.7912,
      lng: 121.6285,
      hasCentralHeating: true,
      beachDistanceM: 450,
      buildYear: 2016,
      elevatorNote: "小高层全电梯入户，无障碍坡道完善",
      coverPosterKey: unsplash("1502672260266-1c1ef2d93688"),
      tags: ["市政集中供暖", "电梯小高层", "步行5分钟早市", "近医院", "适合老人过冬"],
    },
    {
      id: "comm-yangguang-haian",
      cityId: "yintan",
      districtId: "dist-yintan-mid",
      name: "阳光海岸",
      aliases: ["中区阳光海岸", "阳光海景"],
      lat: 36.7945,
      lng: 121.6532,
      hasCentralHeating: true,
      beachDistanceM: 180,
      buildYear: 2018,
      elevatorNote: "高层双电梯，地下车库直达",
      coverPosterKey: unsplash("1512917774080-9991f1c4c750"),
      tags: ["一线正海景", "市政集中供暖", "近大拇指商圈", "双电梯"],
    },
    {
      id: "comm-weilan-wan",
      cityId: "yintan",
      districtId: "dist-yintan-west",
      name: "蔚蓝湾",
      aliases: ["西区蔚蓝湾"],
      lat: 36.7898,
      lng: 121.6194,
      hasCentralHeating: false,
      beachDistanceM: 650,
      buildYear: 2014,
      elevatorNote: "多层步梯为主，1-3 楼轻松上下",
      coverPosterKey: unsplash("1560448204-e02f11c3d0e2"),
      tags: ["高性价比", "安静社区", "买菜方便", "春秋旅居"],
    },
    {
      id: "comm-yuehai-gongguan",
      cityId: "yintan",
      districtId: "dist-yintan-east",
      name: "悦海公馆",
      aliases: ["东区悦海公馆", "悦海公寓"],
      lat: 36.8015,
      lng: 121.6821,
      hasCentralHeating: false,
      beachDistanceM: 220,
      buildYear: 2020,
      elevatorNote: "全新精装公寓，24小时门禁与双电梯",
      coverPosterKey: unsplash("1522708323590-d24dbb6b0267"),
      tags: ["精装托管公寓", "全新家电", "配烘干机", "高速Wi-Fi", "多套可选"],
    },
    {
      id: "comm-shanshui-jiayuan",
      cityId: "yintan",
      districtId: "dist-yintan-east",
      name: "山水嘉苑",
      aliases: ["东区山水嘉苑"],
      lat: 36.7898,
      lng: 121.6194,
      hasCentralHeating: false,
      beachDistanceM: 650,
      buildYear: 2011,
      elevatorNote: "多层步梯为主，1-3 楼轻松上下",
      coverPosterKey: unsplash("1560448204-e02f11c3d0e2"),
      tags: ["二线海景", "安静社区", "买菜方便", "靠近大学"],
    },
    {
      id: "comm-shenlan-xiaochen",
      cityId: "yintan",
      districtId: "dist-yintan-east",
      name: "深蓝小城",
      aliases: ["东区深蓝小城"],
      lat: 36.7898,
      lng: 121.6194,
      hasCentralHeating: false,
      beachDistanceM: 650,
      buildYear: 2011,
      elevatorNote: "多层步梯和小高层电梯为主",
      coverPosterKey: unsplash("1560448204-e02f11c3d0e2"),
      tags: ["三线高档环境", "物业服务好", "小区绿化很好", "靠近医院"],
    },
  ];
  for (const c of communities) {
    await db.community.upsert({ where: { id: c.id }, create: c, update: c });
  }

  // 2. 2 家演示商户 + 带看顾问
  const providers = [
    {
      id: "provider-yintan-haian",
      sceneId: "rental",
      cityId: "yintan",
      name: "银滩海岸旅居置业",
      phone: "0631-5566101",
      wechatId: "yintan_haian",
      status: "ACTIVE",
      config: { intro: "深耕银滩西区/中区 8 年，主打冬季供暖好房与先租后买带看", confirmTimeoutViewingMin: 120, confirmTimeoutStayMin: 720 },
    },
    {
      id: "provider-yintan-sunny",
      sceneId: "rental",
      cityId: "yintan",
      name: "阳光海居托管公寓",
      phone: "0631-5566202",
      wechatId: "yintan_sunny",
      status: "ACTIVE",
      config: { intro: "品牌标准化海景短租/月租托管，一客一换、拎包入住", confirmTimeoutViewingMin: 120, confirmTimeoutStayMin: 720 },
    },
  ];
  for (const p of providers) {
    await db.provider.upsert({ where: { id: p.id }, create: p, update: p });
  }

  const staffs = [
    { id: "staff-haian-lin", providerId: "provider-yintan-haian", name: "林顾问（海岸置业）", openHours: DEFAULT_STAFF_HOURS, active: true },
    { id: "staff-sunny-chen", providerId: "provider-yintan-sunny", name: "陈管家（阳光海居）", openHours: DEFAULT_STAFF_HOURS, active: true },
  ];
  for (const s of staffs) {
    await db.viewingStaff.upsert({ where: { id: s.id }, create: s, update: s });
  }

  // 3. 6 套差异化示例房源（覆盖纯售 / 纯租 / 租售双挂、带视频与无视频、单套间与多套间）
  type SeedProperty = {
    id: string;
    providerId: string;
    cityId: string;
    districtId: string;
    communityId: string;
    title: string;
    subtitle: string;
    layout: string;
    bedrooms: number;
    areaSqm: number;
    floorInfo: string;
    hasElevator: boolean;
    orientation: string;
    seaView: boolean;
    maxGuests: number;
    amenities: string[];
    highlights: string[];
    description: string;
    coverPosterKey: string;
    saleEnabled: boolean;
    saleConfig: Prisma.InputJsonValue | undefined;
    rentEnabled: boolean;
    rentConfig: Prisma.InputJsonValue | undefined;
    sort: number;
    units: { id: string; unitLabel: string }[];
    media: {
      id: string;
      type: "IMAGE" | "VIDEO";
      roomTag: string;
      storageKey: string;
      posterKey?: string;
      durationSec?: number;
      caption: string;
      sort: number;
    }[];
  };

  const properties: SeedProperty[] = [
    {
      id: "prop-hj-2b-warm",
      providerId: "provider-yintan-haian",
      cityId: "yintan",
      districtId: "dist-yintan-west",
      communityId: "comm-haijing-huayuan",
      title: "海景花园 · 南北通透供暖电梯两居",
      subtitle: "带父母过冬口碑首推 · 步行5分钟早市与医院",
      layout: "2室1厅1卫",
      bedrooms: 2,
      areaSqm: 82,
      floorInfo: "6/11层",
      hasElevator: true,
      orientation: "南北通透",
      seaView: false,
      maxGuests: 4,
      amenities: ["市政集中供暖", "电梯", "独立厨房可做饭", "洗衣机", "双南卧室", "宽带Wi-Fi"],
      highlights: ["冬季暖气22℃稳定", "出门即西区早市", "支持先租后买"],
      description:
        "西区海景花园中层电梯两居，双卧室朝南阳光充足，已开通市政集中供暖与天然气灶具，做饭买菜极为方便。楼道干净无台阶，特别适合带70岁以上父母冬季过冬或长住养老，支持先短住体验再考虑入手。",
      coverPosterKey: unsplash("1502672260266-1c1ef2d93688"),
      saleEnabled: true,
      saleConfig: {
        listPriceWan: 32.8,
        unitPricePerSqm: 4000,
        propertyRights: "70年大产权 · 满五唯一",
        taxNote: "税费极低，支持全款或按揭",
        negotiable: true,
      },
      rentEnabled: true,
      rentConfig: {
        minStayDays: 2,
        depositCents: 100000,
        utilityNote: "7天内短住包水电；7天以上水电燃气按民用表自理，物业费房东承担",
        baseDailyCents: 14000,
        seasonalDailyRates: [
          { name: "暑期旺季", months: [7, 8], dailyCents: 24000 },
          { name: "冬季淡季", months: [11, 12, 1, 2, 3, 4], dailyCents: 10000 },
        ],
        specialDateRates: [{ name: "国庆假期", start: "2026-10-01", end: "2026-10-08", dailyCents: 28000 }],
        durationDiscounts: STANDARD_RENT_DISCOUNTS,
      },
      sort: 1,
      units: [{ id: "unit-hj-2b-1", unitLabel: "6号楼602" }],
      media: [
        {
          id: "med-hj-1",
          type: "VIDEO",
          roomTag: "walkthrough",
          storageKey: "providers/provider-yintan-haian/videos/hj-2b-walkthrough.mp4",
          posterKey: unsplash("1502672260266-1c1ef2d93688"),
          durationSec: 52,
          caption: "一镜到底全屋走拍：展示南向阳光客厅、市政暖气片实测22度、燃气厨房做饭空间与小区直通早市南门",
          sort: 1,
        },
        {
          id: "med-hj-2",
          type: "IMAGE",
          roomTag: "living",
          storageKey: unsplash("1502672260266-1c1ef2d93688"),
          caption: "明亮南向客厅与餐桌",
          sort: 2,
        },
        {
          id: "med-hj-3",
          type: "IMAGE",
          roomTag: "bedroom",
          storageKey: unsplash("1540518614846-7eded433c457"),
          caption: "主卧实木大床，采光温暖",
          sort: 3,
        },
      ],
    },
    {
      id: "prop-yg-2b-seaview",
      providerId: "provider-yintan-haian",
      cityId: "yintan",
      districtId: "dist-yintan-mid",
      communityId: "comm-yangguang-haian",
      title: "阳光海岸 · 一线正海景供暖电梯两居",
      subtitle: "15楼无遮挡看海阳台 · 集中供暖+大拇指商圈",
      layout: "2室2厅1卫",
      bedrooms: 2,
      areaSqm: 89,
      floorInfo: "15/18层",
      hasElevator: true,
      orientation: "朝南一线看海",
      seaView: true,
      maxGuests: 4,
      amenities: ["一线正海景", "市政集中供暖", "双电梯", "大阳台茶座", "独立厨房", "智能门锁"],
      highlights: ["180°无遮挡海景", "冬天供暖足", "租售双挂可先试住"],
      description:
        "中区阳光海岸高楼层一线海景两居，站在南阳台就能俯瞰银滩白沙滩与日出。双电梯入户且带市政集中供暖，步行6分钟到大拇指商圈，既适合品质过冬度假，也是极具稀缺性的海景自住/资产房。",
      coverPosterKey: unsplash("1512917774080-9991f1c4c750"),
      saleEnabled: true,
      saleConfig: {
        listPriceWan: 46.5,
        unitPricePerSqm: 5224,
        propertyRights: "70年商品房 · 满二",
        taxNote: "含全屋品牌家具家电拎包入住",
        negotiable: true,
      },
      rentEnabled: true,
      rentConfig: {
        minStayDays: 2,
        depositCents: 150000,
        utilityNote: "7天内短住包水电；7天以上按民用表实缴，物业费免收",
        baseDailyCents: 19000,
        seasonalDailyRates: [
          { name: "暑期旺季", months: [7, 8], dailyCents: 32000 },
          { name: "冬季淡季", months: [11, 12, 1, 2, 3, 4], dailyCents: 13000 },
        ],
        specialDateRates: [{ name: "国庆假期", start: "2026-10-01", end: "2026-10-08", dailyCents: 36000 }],
        durationDiscounts: STANDARD_RENT_DISCOUNTS,
      },
      sort: 2,
      units: [{ id: "unit-yg-2b-1", unitLabel: "2号楼1503" }],
      media: [
        {
          id: "med-yg-1",
          type: "VIDEO",
          roomTag: "balcony_seaview",
          storageKey: "providers/provider-yintan-haian/videos/yg-2b-seaview.mp4",
          posterKey: unsplash("1512917774080-9991f1c4c750"),
          durationSec: 45,
          caption: "15楼南阳台实拍无遮挡海景与海浪声，顺拍客厅大落地窗、两间海景卧室与集中供暖设施",
          sort: 1,
        },
        {
          id: "med-yg-2",
          type: "IMAGE",
          roomTag: "balcony_seaview",
          storageKey: unsplash("1512917774080-9991f1c4c750"),
          caption: "一线南向看海大阳台",
          sort: 2,
        },
      ],
    },
    {
      id: "prop-yg-3b-sale",
      providerId: "provider-yintan-haian",
      cityId: "yintan",
      districtId: "dist-yintan-mid",
      communityId: "comm-yangguang-haian",
      title: "阳光海岸 · 改善三居室海景精装大平层（仅售）",
      subtitle: "三代同堂一步到位 · 满五唯一急售诚意谈价",
      layout: "3室2厅2卫",
      bedrooms: 3,
      areaSqm: 118,
      floorInfo: "12/18层",
      hasElevator: true,
      orientation: "南北通透看海",
      seaView: true,
      maxGuests: 6,
      amenities: ["一线海景", "市政集中供暖", "双卫生间", "电梯", "带地下车位"],
      highlights: ["双卫三居稀缺户型", "附赠固定车位", "原房东自住保养极新"],
      description:
        "阳光海岸稀缺三室两厅双卫边户，三代同堂居住互不打扰。全屋实木环保精装，原房东自住保养极佳，市政集中供暖全覆盖，仅出售不出租，随时可约实地或微信视频带看。",
      coverPosterKey: unsplash("1600585154340-be6161a56a0c"),
      saleEnabled: true,
      saleConfig: {
        listPriceWan: 58.0,
        unitPricePerSqm: 4915,
        propertyRights: "70年大产权 · 满五唯一",
        taxNote: "含固定地下车位，税费省心",
        negotiable: true,
      },
      rentEnabled: false,
      rentConfig: undefined,
      sort: 3,
      units: [],
      media: [
        {
          id: "med-yg3-1",
          type: "IMAGE",
          roomTag: "living",
          storageKey: unsplash("1600585154340-be6161a56a0c"),
          caption: "宽敞通透大客厅，暂无录播视频支持预约微信视频实时带看",
          sort: 1,
        },
      ],
    },
    {
      id: "prop-wl-1b-budget",
      providerId: "provider-yintan-haian",
      cityId: "yintan",
      districtId: "dist-yintan-west",
      communityId: "comm-weilan-wan",
      title: "蔚蓝湾 · 亲民一居室安静养老房（高性价比）",
      subtitle: "预算友好 · 2楼轻松上下 · 步行8分钟到西区早市",
      layout: "1室1厅1卫",
      bedrooms: 1,
      areaSqm: 54,
      floorInfo: "2/6层（步梯）",
      hasElevator: false,
      orientation: "朝南",
      seaView: false,
      maxGuests: 2,
      amenities: ["独立厨房", "冷暖空调", "洗衣机", "宽带Wi-Fi", "安静社区"],
      highlights: ["月租折后仅1500+档位", "低楼层步梯不费劲", "总价18万起"],
      description:
        "西区蔚蓝湾2楼朝南精装一居，户型方正无浪费，厨房厨具齐全。社区安静、生活成本极低，适合1-2人春秋季旅居或预算敏感的置业客（注：本楼栋为冷暖空调采暖，无市政集中供暖）。",
      coverPosterKey: unsplash("1560448204-e02f11c3d0e2"),
      saleEnabled: true,
      saleConfig: {
        listPriceWan: 18.8,
        unitPricePerSqm: 3481,
        propertyRights: "70年大产权 · 满五",
        taxNote: "低总价上车盘，可随时过户",
        negotiable: true,
      },
      rentEnabled: true,
      rentConfig: {
        minStayDays: 3,
        depositCents: 60000,
        utilityNote: "水电燃气按民用表自理，免物业费与宽带费",
        baseDailyCents: 8500,
        seasonalDailyRates: [
          { name: "暑期旺季", months: [7, 8], dailyCents: 15000 },
          { name: "冬季淡季", months: [11, 12, 1, 2, 3, 4], dailyCents: 7000 },
        ],
        specialDateRates: [{ name: "国庆假期", start: "2026-10-01", end: "2026-10-08", dailyCents: 18000 }],
        durationDiscounts: STANDARD_RENT_DISCOUNTS,
      },
      sort: 4,
      units: [{ id: "unit-wl-1b-1", unitLabel: "11号楼201" }],
      media: [
        {
          id: "med-wl-1",
          type: "IMAGE",
          roomTag: "living",
          storageKey: unsplash("1560448204-e02f11c3d0e2"),
          caption: "整洁朝南一居室客厅与阳台",
          sort: 1,
        },
      ],
    },
    {
      id: "prop-yh-2b-apt",
      providerId: "provider-yintan-sunny",
      cityId: "yintan",
      districtId: "dist-yintan-east",
      communityId: "comm-yuehai-gongguan",
      title: "悦海公馆 · 精装海景电梯两居托管公寓（同房型2套）",
      subtitle: "一客一换酒店标准 · 配烘干机与高速Wi-Fi · 拎包短租/月租",
      layout: "2室1厅1卫",
      bedrooms: 2,
      areaSqm: 78,
      floorInfo: "9-11/16层",
      hasElevator: true,
      orientation: "东南看海",
      seaView: true,
      maxGuests: 4,
      amenities: ["海景飘窗", "电梯", "洗烘一体机", "高速千兆Wi-Fi", "电磁炉简餐厨房", "24h管家"],
      highlights: ["同房型2套充足库存", "洗烘一体不怕海风潮湿", "远程办公与家庭度假优选"],
      description:
        "阳光海居品牌直营的悦海公馆精装海景两居，全新家具家电配洗烘一体机和独立办公书桌，步行3分钟到海边步道。同房型共有2套物理套间统一维护，暑期档期更充裕、按天随订随住。",
      coverPosterKey: unsplash("1522708323590-d24dbb6b0267"),
      saleEnabled: false,
      saleConfig: undefined,
      rentEnabled: true,
      rentConfig: {
        minStayDays: 2,
        depositCents: 100000,
        utilityNote: "7天内短住全包水电；7天以上水电按表计费，每周赠送1次基础保洁",
        baseDailyCents: 16000,
        seasonalDailyRates: [
          { name: "暑期旺季", months: [7, 8], dailyCents: 28000 },
          { name: "冬季淡季", months: [11, 12, 1, 2, 3, 4], dailyCents: 11000 },
        ],
        specialDateRates: [{ name: "国庆假期", start: "2026-10-01", end: "2026-10-08", dailyCents: 32000 }],
        durationDiscounts: STANDARD_RENT_DISCOUNTS,
      },
      sort: 5,
      units: [
        { id: "unit-yh-2b-a", unitLabel: "A座905" },
        { id: "unit-yh-2b-b", unitLabel: "A座1105" },
      ],
      media: [
        {
          id: "med-yh-1",
          type: "VIDEO",
          roomTag: "walkthrough",
          storageKey: "providers/provider-yintan-sunny/videos/yh-2b-apt.mp4",
          posterKey: unsplash("1522708323590-d24dbb6b0267"),
          durationSec: 38,
          caption: "公寓实拍走拍：海景飘窗、洗烘一体机、千兆宽带办公区与酒店级纯棉床品",
          sort: 1,
        },
        {
          id: "med-yh-2",
          type: "IMAGE",
          roomTag: "living",
          storageKey: unsplash("1522708323590-d24dbb6b0267"),
          caption: "现代简约精装客厅",
          sort: 2,
        },
      ],
    },
    {
      id: "prop-hj-1b-sunny",
      providerId: "provider-yintan-sunny",
      cityId: "yintan",
      districtId: "dist-yintan-west",
      communityId: "comm-haijing-huayuan",
      title: "海景花园 · 供暖电梯大一居（阳光海居托管）",
      subtitle: "西区集中供暖+品牌托管保洁 · 情侣/老两口过冬省心选",
      layout: "1室1厅1卫",
      bedrooms: 1,
      areaSqm: 60,
      floorInfo: "8/11层",
      hasElevator: true,
      orientation: "朝南全明",
      seaView: false,
      maxGuests: 2,
      amenities: ["市政集中供暖", "电梯", "品牌全套厨具", "洗衣机", "宽带Wi-Fi", "管家服务"],
      highlights: ["西区供暖一居稀缺", "早市医院步行5分钟", "月租高折扣"],
      description:
        "阳光海居托管的西区海景花园8楼电梯大一居，通市政集中供暖与天然气，阳光全天直射客厅和卧室。适合老两口过冬或单人/情侣长住，楼下买菜就医极便利，享受品牌管家24小时响应。",
      coverPosterKey: unsplash("1493809842364-78817add7ffb"),
      saleEnabled: false,
      saleConfig: undefined,
      rentEnabled: true,
      rentConfig: {
        minStayDays: 2,
        depositCents: 80000,
        utilityNote: "7天内短住包水电；7天以上水电燃气按民用表自理，物业费全免",
        baseDailyCents: 11500,
        seasonalDailyRates: [
          { name: "暑期旺季", months: [7, 8], dailyCents: 20000 },
          { name: "冬季淡季", months: [11, 12, 1, 2, 3, 4], dailyCents: 8800 },
        ],
        specialDateRates: [{ name: "国庆假期", start: "2026-10-01", end: "2026-10-08", dailyCents: 22000 }],
        durationDiscounts: STANDARD_RENT_DISCOUNTS,
      },
      sort: 6,
      units: [{ id: "unit-hj-1b-1", unitLabel: "3号楼801" }],
      media: [
        {
          id: "med-hj1-1",
          type: "VIDEO",
          roomTag: "walkthrough",
          storageKey: "providers/provider-yintan-sunny/videos/hj-1b-warm.mp4",
          posterKey: unsplash("1493809842364-78817add7ffb"),
          durationSec: 41,
          caption: "大一居实拍视频：展示朝南落地窗暖阳、市政暖气、独立明厨与电梯入户动线",
          sort: 1,
        },
        {
          id: "med-hj1-2",
          type: "IMAGE",
          roomTag: "living",
          storageKey: unsplash("1493809842364-78817add7ffb"),
          caption: "温暖朝南客厅",
          sort: 2,
        },
      ],
    },
  ];

  for (const p of properties) {
    const primaryVideo = p.media.find((m) => m.type === "VIDEO");
    const propData = {
      providerId: p.providerId,
      cityId: p.cityId,
      districtId: p.districtId,
      communityId: p.communityId,
      title: p.title,
      subtitle: p.subtitle,
      layout: p.layout,
      bedrooms: p.bedrooms,
      areaSqm: p.areaSqm,
      floorInfo: p.floorInfo,
      hasElevator: p.hasElevator,
      orientation: p.orientation,
      seaView: p.seaView,
      maxGuests: p.maxGuests,
      amenities: p.amenities,
      highlights: p.highlights,
      description: p.description,
      coverPosterKey: p.coverPosterKey,
      hasVideo: Boolean(primaryVideo),
      primaryVideoDurationSec: primaryVideo?.durationSec ?? null,
      saleEnabled: p.saleEnabled,
      saleConfig: p.saleConfig,
      rentEnabled: p.rentEnabled,
      rentConfig: p.rentConfig,
      active: true,
      sort: p.sort,
    };
    await db.property.upsert({ where: { id: p.id }, create: { id: p.id, ...propData }, update: propData });

    for (const u of p.units) {
      await db.rentalUnit.upsert({
        where: { id: u.id },
        create: { id: u.id, propertyId: p.id, unitLabel: u.unitLabel, active: true },
        update: { unitLabel: u.unitLabel, active: true },
      });
    }

    for (const m of p.media) {
      await db.propertyMedia.upsert({
        where: { id: m.id },
        create: {
          id: m.id,
          providerId: p.providerId,
          propertyId: p.id,
          type: m.type,
          roomTag: m.roomTag,
          storageKey: m.storageKey,
          posterKey: m.posterKey ?? null,
          durationSec: m.durationSec ?? null,
          caption: m.caption,
          moderationStatus: "APPROVED",
          sort: m.sort,
        },
        update: {
          type: m.type,
          roomTag: m.roomTag,
          storageKey: m.storageKey,
          posterKey: m.posterKey ?? null,
          durationSec: m.durationSec ?? null,
          caption: m.caption,
          moderationStatus: "APPROVED",
          sort: m.sort,
        },
      });
    }
  }

  console.log(
    `✅ 房产演示种子完成：1 城市、${districts.length} 片区、${communities.length} 小区、${providers.length} 商户、${properties.length} 套房源`,
  );
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => db.$disconnect());
