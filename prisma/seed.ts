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
// 21 款发型各自对应 1 张不重复的 Unsplash 实拍图（按发型特征匹配，正式上线请换成店家实拍并上传 OSS）
const photoFor: Record<string, string> = {
  // ── 6 张首页轮播精选（清爽发型 + 亮丽背景：2 男士 + 4 女士）──
  "f-03": unsplash("1698769184067-9d2739803323"), // 天蓝亮丽背景，亚洲女生清爽经典波波头
  "m-01": unsplash("1542909168-82c3e7fdca5c"), // 明亮浅灰棚拍，亚裔男生蓬松韩式纹理短发
  "f-02": unsplash("1531923610693-c816870f3b44"), // 纯白亮丽背景，笑容灿烂的亚洲女生气质锁骨发
  "f-01": unsplash("1557053910-d9eadeed1c58"), // 暖橙明快背景，慵懒法式刘海微卷短发
  "m-02": unsplash("1630005118472-7eb1b497a358"), // 阳光通透背景，两侧渐变利落美式短发
  "f-05": unsplash("1500336624523-d727130c3328"), // 湛蓝晴空背景，灵动大波浪长卷发
  // ── 其余 15 款发型（各不重复，贴近发型名称与人群）──
  "m-03": unsplash("1648474484044-bb82df2f5a1f"), // 明亮背景西装男士，干练商务三七侧分
  "m-04": unsplash("1609846685336-9cb06880bb48"), // 暖黄背景阳光青年，蓬松碎盖短发
  "m-05": unsplash("1480455624313-e29b44bbfde1"), // 暖光户外男士，经典复古油头背头
  "m-06": unsplash("1600878459138-e1123b37cb30"), // 纯白背景清爽男士，利落精神圆寸
  "m-07": unsplash("1648414596876-cd3cdca6ed97"), // 阳光户外青年，中长层次潮流狼尾
  "m-08": unsplash("1671747977100-c452f8007ac2"), // 儒雅花白发长者，精神利落短发
  "m-09": unsplash("1703098515408-2b317412afbb"), // 近景特写，自然蓬松男士纹理烫卷发
  "f-04": unsplash("1650091903034-5f3bb37c35d2"), // 清新青蓝背景，优雅蓬松短卷发
  "f-06": unsplash("1619235327941-c0e47a3ac74a"), // 阳光绿意背景，亚洲女生柔顺黑长直
  "f-07": unsplash("1713180760639-d374f06f6e29"), // 纯白明亮背景，丰盈蓬松高层次羊毛卷
  "f-08": unsplash("1638064432604-8da1fc75de09"), // 沙龙实拍，温柔显白奶茶色染发造型
  "f-09": unsplash("1645378999514-7ec78b1b9eaa"), // 纯白明亮背景，端庄银发长者气质短发
  "f-10": unsplash("1574842537689-5407308d37bb"), // 极简浅灰棚拍，清爽利落齐耳短发
  "k-01": unsplash("1597113117918-eb40fe0b84e7"), // 蓝天花田背景，开心小男孩清爽短发
  "k-02": unsplash("1700878032566-6114a7c1119a"), // 居家自然光，慈祥长者整洁洗剪吹短发
};

// 首页轮播 6 款精选（2 男士 + 4 女士）：同时用于 shop.banners 与 Style.sort 前 6 位（首页轮播卡读取前 6 款）
const CAROUSEL_STYLE_IDS = ["f-03", "m-01", "f-02", "f-01", "m-02", "f-05"] as const;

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
  const styleTitleById = Object.fromEntries(styles.map(([id, title]) => [id, title]));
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
    banners: CAROUSEL_STYLE_IDS.map((styleId) => ({
      kind: "style" as const,
      image: photoFor[styleId],
      styleId,
      title: styleTitleById[styleId],
    })),
  };
  await db.shop.upsert({ where: { id: SHOP }, create: { id: SHOP, ...shopData }, update: shopData });
  if (!(await db.stylist.count({ where: { shopId: SHOP } }))) {
    await db.stylist.create({ data: { shopId: SHOP, name: "店长（默认）" } });
  }
  for (const s of services) {
    await db.service.upsert({ where: { id: s.id }, create: { ...s, shopId: SHOP }, update: s });
  }
  const carouselOrder = new Map<string, number>(CAROUSEL_STYLE_IDS.map((id, idx) => [id, idx]));
  let restSort = CAROUSEL_STYLE_IDS.length;
  for (const [id, title, gender, length, serviceId, tags, description] of styles) {
    const sort = carouselOrder.get(id) ?? restSort++;
    const data = { title, gender, length, serviceId, tags, description, imageKeys: [photoFor[id]], sort, shopId: SHOP };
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
