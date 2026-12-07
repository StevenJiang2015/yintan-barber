import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";

// 演示数据：1 家店、1 位默认理发师、5 个服务项目、21 款发型。可重复执行（upsert）。
// 图片 key 可以是 OSS 对象 key，也可以是完整图片地址（见 src/core/images.ts）；当前使用 Unsplash 免费授权图作为演示图，
// 正式上线请换成店家实拍图并上传 OSS。
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
const SHOP = "yintan-01";

const services = [
  { id: "svc-cut-m", name: "男士精剪", priceCents: 3800, durationMin: 30, defaultFor: ["male", "any"] },
  { id: "svc-cut-f", name: "女士剪发", priceCents: 5800, durationMin: 60, defaultFor: ["female"] },
  { id: "svc-kids", name: "儿童/长者理发", priceCents: 2800, durationMin: 30 },
  { id: "svc-perm", name: "烫发造型", priceCents: 12800, durationMin: 120 },
  { id: "svc-dye", name: "染发", priceCents: 16800, durationMin: 120 },
];

const unsplash = (id: string) => `https://images.unsplash.com/photo-${id}?auto=format&fit=crop&w=400&q=80`;
const PHOTO = {
  chair: unsplash("1585747860715-2ba37e788b70"), // 复古理发椅，砖墙与暖光
  salon: unsplash("1560066984-138dadb4c035"), // 明亮的现代美发店
  senior: unsplash("1503951914875-452162b0f3f1"), // 理发师为长者修面
  wavy: unsplash("1522337360788-8b13dee7a37e"), // 柔顺的栗色长卷发
  fade: unsplash("1630827020718-3433092696e7"), // 男士渐变短发侧面
};
// 发型图按类别配图（演示用）：同一张图对应一类发型，换成店家实拍后直接改 imageKeys 即可
const photoFor: Record<string, string> = {
  "m-01": PHOTO.fade, "m-02": PHOTO.chair, "m-03": PHOTO.salon, "m-04": PHOTO.fade, "m-05": PHOTO.senior,
  "m-06": PHOTO.chair, "m-07": PHOTO.salon, "m-08": PHOTO.senior, "m-09": PHOTO.fade,
  "f-01": PHOTO.wavy, "f-02": PHOTO.salon, "f-03": PHOTO.wavy, "f-04": PHOTO.wavy, "f-05": PHOTO.wavy,
  "f-06": PHOTO.wavy, "f-07": PHOTO.salon, "f-08": PHOTO.wavy, "f-09": PHOTO.senior, "f-10": PHOTO.salon,
  "k-01": PHOTO.salon, "k-02": PHOTO.senior,
};

type S = [id: string, title: string, gender: string, length: string, service: string, tags: string[], description: string];
const styles: S[] = [
  ["m-01", "韩式纹理短发", "male", "short", "svc-cut-m", ["短发", "纹理", "清爽", "显年轻"], "蓬松有层次，日常打理 5 分钟"],
  ["m-02", "美式渐变寸头", "male", "short", "svc-cut-m", ["寸头", "渐变", "短发", "清爽"], "两侧渐变，夏天海边首选"],
  ["m-03", "商务三七侧分", "male", "short", "svc-cut-m", ["商务", "侧分", "油头"], "干练稳重，适合上班族"],
  ["m-04", "日系碎盖", "male", "short", "svc-cut-m", ["碎盖", "短发", "学生", "显年轻"], "修饰脸型，减龄利器"],
  ["m-05", "复古背头", "male", "medium", "svc-cut-m", ["背头", "油头", "复古"], "需配合发蜡，气场十足"],
  ["m-06", "精神圆寸", "male", "short", "svc-cut-m", ["寸头", "清爽", "免打理"], "免打理，游泳也方便"],
  ["m-07", "潮流狼尾", "male", "medium", "svc-cut-m", ["狼尾", "潮流", "个性"], "年轻人的个性之选"],
  ["m-08", "长者精神短发", "male", "short", "svc-kids", ["长者", "短发", "显年轻", "清爽"], "利落精神，老年朋友最爱"],
  ["m-09", "男士纹理烫", "male", "short", "svc-perm", ["烫", "纹理", "卷", "蓬松"], "自然卷度，增加发量感"],
  ["f-01", "法式刘海短发", "female", "short", "svc-cut-f", ["短发", "刘海", "显年轻"], "慵懒法式，显脸小"],
  ["f-02", "气质锁骨发", "female", "medium", "svc-cut-f", ["中长发", "锁骨发", "显脸小"], "长短适中，百搭不挑脸"],
  ["f-03", "经典波波头", "female", "short", "svc-cut-f", ["短发", "波波头", "清爽"], "圆润饱满，修饰头型"],
  ["f-04", "优雅短卷发", "female", "short", "svc-perm", ["短发", "卷", "烫", "显年轻"], "蓬松有型，阿姨们的人气款"],
  ["f-05", "大波浪长卷", "female", "long", "svc-perm", ["长发", "卷", "烫", "大波浪"], "温柔大气，拍照好看"],
  ["f-06", "柔顺黑长直", "female", "long", "svc-cut-f", ["长发", "直发", "柔顺"], "修剪发尾 + 打薄"],
  ["f-07", "高层次羊毛卷", "female", "medium", "svc-perm", ["卷", "烫", "蓬松"], "发量少也显多"],
  ["f-08", "奶茶色染发", "female", "medium", "svc-dye", ["染", "显白", "温柔"], "低调显白，不挑肤色"],
  ["f-09", "长者气质短发", "female", "short", "svc-kids", ["长者", "短发", "显年轻"], "端庄大方，好打理"],
  ["f-10", "清爽齐耳短发", "female", "short", "svc-cut-f", ["短发", "清爽", "学生"], "夏天清爽不闷热"],
  ["k-01", "儿童清爽短发", "unisex", "short", "svc-kids", ["儿童", "短发", "清爽"], "小朋友不哭不闹，10 分钟搞定"],
  ["k-02", "长者洗剪吹", "unisex", "short", "svc-kids", ["长者", "短发", "洗剪吹"], "可预约，到店不排队"],
];

async function main() {
  const hours = Array.from({ length: 7 }, () => ["09:00", "21:00"]);
  const shopData = {
    name: "银滩造型（示意店）",
    intro: "银滩人气理发店，10 年老师傅。在线预约 · 店家确认 · 到店提醒，不用排队。",
    address: "山东省威海市乳山市银滩旅游度假区（示意地址）",
    lat: 36.7926,
    lng: 121.6513,
    phone: "0631-0000000",
    openHours: hours,
    slotMinutes: 30,
    maxPeople: 6,
    confirmTimeoutMin: 30,
    ownerPhone: "13800000000",
    banners: [
      { kind: "style", image: PHOTO.fade, styleId: "m-01", title: "韩式纹理短发" },
      { kind: "style", image: PHOTO.wavy, styleId: "f-04", title: "优雅短卷发" },
      { kind: "shop", image: PHOTO.chair, title: "银滩造型" },
      { kind: "style", image: PHOTO.salon, styleId: "f-02", title: "气质锁骨发" },
    ],
  };
  await db.shop.upsert({ where: { id: SHOP }, create: { id: SHOP, ...shopData }, update: shopData });
  if (!(await db.stylist.count({ where: { shopId: SHOP } }))) {
    await db.stylist.create({ data: { shopId: SHOP, name: "店长（默认）" } });
  }
  for (const s of services) {
    await db.service.upsert({ where: { id: s.id }, create: { ...s, shopId: SHOP }, update: s });
  }
  for (const [i, [id, title, gender, length, serviceId, tags, description]] of styles.entries()) {
    const data = { title, gender, length, serviceId, tags, description, imageKeys: [photoFor[id]], sort: i, shopId: SHOP };
    await db.style.upsert({ where: { id }, create: { id, ...data }, update: data });
  }
  console.log(`✅ 种子数据完成：1 家店、${services.length} 个服务、${styles.length} 款发型`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => db.$disconnect());
