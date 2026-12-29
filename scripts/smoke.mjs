// 端到端冒烟测试：需先运行 npm run db:local、npm run dev（LLM_MODE=mock、SMS_MODE=mock、DEMO_MODE=true）。
// 用法：npm run smoke（⚠️ 只允许本地数据库，运行前会清空预约/对话/用户等业务数据，店铺与发型数据保留）
// 覆盖：对话→确认卡→验证码→预约、时段冲突与并发防超卖、店主绑定与确认、签名链接拒绝、定时任务鉴权、快进完成、评价。
import "dotenv/config";
import { SignJWT } from "jose";
import pg from "pg";

const BASE = (process.env.SMOKE_BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");
const secret = new TextEncoder().encode(process.env.TOKEN_SECRET);
let failures = 0;

function check(name, ok, detail = "") {
  console.log(`${ok ? "✅" : "❌"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

class Client {
  cookie = "";
  async req(path, { method, body } = {}) {
    const res = await fetch(BASE + path, {
      method: method ?? (body ? "POST" : "GET"),
      headers: { ...(body ? { "content-type": "application/json" } : {}), cookie: this.cookie },
      body: body ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.getSetCookie?.() ?? [];
    for (const c of set) if (c.startsWith("yb_sid=")) this.cookie = c.split(";")[0];
    const text = await res.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      json = text;
    }
    return { status: res.status, json, text };
  }
  async chat(payload) {
    const { text } = await this.req("/api/chat", { body: typeof payload === "string" ? { text: payload } : payload });
    const events = text.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
    return {
      text: events.filter((e) => e.t === "text").map((e) => e.d).join(""),
      cards: events.filter((e) => e.t === "card").map((e) => e.d),
      suggestions: events.findLast((e) => e.t === "suggest")?.d ?? [],
    };
  }
  async book(card, phone) {
    await this.req("/api/sms/send", { body: { phone } });
    return this.req("/api/bookings", { body: { token: card.token, idempotencyKey: crypto.randomUUID(), agree: true, phone, code: "123456" } });
  }
}

const confirmCard = (r) => r.cards.find((c) => c.type === "booking_confirm");
const sign = (payload, exp = "1h") => new SignJWT(payload).setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime(exp).sign(secret);
const phone = () => `139${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;

// “明天”的上海日期，用于校验落库时间
const shTomorrow = new Date(Date.now() + 8 * 3600e3 + 86400e3).toISOString().slice(0, 10);

async function resetLocalData() {
  const url = process.env.DATABASE_URL ?? "";
  if (!/@(localhost|127\.0\.0\.1)[:/]/.test(url)) {
    console.error("为安全起见，冒烟测试只在本地数据库（localhost）上运行，并会清空预约/对话等业务数据。");
    process.exit(1);
  }
  const db = new pg.Client(url);
  await db.connect();
  await db.query(`TRUNCATE "BookingEvent", "Review", "Booking", "Message", "Conversation", "Job", "NotifyLog", "SmsCode";
    DELETE FROM "Style" WHERE "shopId" = 'yintan-02';
    DELETE FROM "Service" WHERE "shopId" = 'yintan-02';
    DELETE FROM "Stylist" WHERE "shopId" = 'yintan-02';
    DELETE FROM "Shop" WHERE id = 'yintan-02';
    UPDATE "Shop" SET "ownerUserId" = NULL, "ownerOpenid" = NULL; DELETE FROM "User";`);
  await db.end();
}

async function main() {
  await resetLocalData();
  const health = await new Client().req("/api/health");
  check("健康检查（数据库 + UTC 时区）", health.status === 200, JSON.stringify(health.json));

  // 1. 用户 A：选款 → 日期 → 时间 → 人数 → 确认卡 → 验证码 → 预约
  const a = new Client();
  await a.req("/api/session");
  let r = await a.chat({ action: { type: "quick", name: "styles" } });
  check("快捷按钮【看发型】返回发型卡", r.cards[0]?.type === "styles" && r.cards[0].items.length === 3);
  r = await a.chat({ action: { type: "pick_style", styleId: "m-01" } });
  check("选中款式后询问日期", r.text.includes("哪天"), r.text);
  r = await a.chat("明天");
  check("选择日期后给出可约时间", r.suggestions.some((s) => s.startsWith("明天")), r.suggestions.join(" / "));
  r = await a.chat("明天 15:00");
  check("选择时间后询问人数", r.text.includes("几位"), r.text);
  r = await a.chat("2人");
  const cardA = confirmCard(r);
  check("信息齐全后生成确认卡（价格来自数据库）", cardA?.summary.priceText === "¥76 起", cardA?.summary.priceText);

  const noPhone = await a.req("/api/bookings", { body: { token: cardA.token, idempotencyKey: crypto.randomUUID(), agree: true } });
  check("未绑定手机时要求验证", noPhone.json.error === "need_phone");
  const bookedA = await a.book(cardA, phone());
  const bA = bookedA.json.booking;
  check("创建预约成功（PENDING）", bA?.status === "PENDING", bA?.bookingNo);
  check("落库时间正确（明天 15:00 上海时间）", bA?.startAt === new Date(`${shTomorrow}T15:00:00+08:00`).toISOString(), bA?.startAt);

  // 2. 用户 B：同一时段不可再约；另选时段 OK
  const b = new Client();
  r = await b.chat("明天下午3点两个人");
  check("已占用时段不出确认卡", !confirmCard(r), r.text);
  r = await b.chat("明天下午5点一个人");
  const cardB = confirmCard(r);
  check("空闲时段出确认卡（未选款按性别默认项目）", !!cardB, cardB?.summary.serviceName);
  const bookedB = await b.book(cardB, phone());
  check("用户 B 预约成功", bookedB.json.booking?.status === "PENDING");

  // 3. 并发防超卖：C、D 同时拿到同一时段的确认卡并同时提交
  const c = new Client();
  const d = new Client();
  const [rc, rd] = await Promise.all([c.chat("明天晚上7点一个人"), d.chat("明天晚上7点一个人")]);
  const results = await Promise.all([c.book(confirmCard(rc), phone()), d.book(confirmCard(rd), phone())]);
  const codes = results.map((x) => x.status).sort();
  check("并发提交同一时段：一个成功、一个 409", codes[0] === 200 && codes[1] === 409, codes.join(","));

  // 4. 店主绑定 → 工作台 → 确认 A
  const m = new Client();
  const legacyBind = await m.req("/api/merchant/bind", { body: { token: await sign({ p: "bind", shopId: "yintan-01" }) } });
  check("无场景前缀的旧绑定令牌被拒绝", legacyBind.status === 400);
  const bind = await m.req("/api/merchant/bind", { body: { token: await sign({ p: "haircut:bind", shopId: "yintan-01" }) } });
  check("店主绑定（haircut:bind）", bind.json.ok === true);
  const list = await m.req("/api/merchant/bookings");
  check("工作台看到待确认预约", list.json.pending?.some((x) => x.id === bA.id), `${list.json.pending?.length} 条`);
  const conf = await m.req(`/api/bookings/${bA.id}/action`, { body: { action: "confirm" } });
  check("店主确认 → CONFIRMED", conf.json.booking?.status === "CONFIRMED");
  const hist = await a.req("/api/chat/history");
  check("用户对话中出现“店家已确认”通知", JSON.stringify(hist.json).includes("店家已确认"));

  // 5. 演示模式：非店主凭签名链接拒绝 B；无签名或错店签名被拒绝
  const x = new Client();
  const bId = bookedB.json.booking.id;
  const noSig = await x.req(`/api/bookings/${bId}/action`, { body: { action: "reject" } });
  check("无签名的非店主不能操作", noSig.status === 403);
  const wrongShopSig = await x.req(`/api/bookings/${bId}/action`, {
    body: { action: "reject", reason: "测试", t: await sign({ p: "haircut:merchant", bid: bId, shopId: "yintan-02" }) },
  });
  check("串店签名链接被拒绝 403", wrongShopSig.status === 403);
  const rej = await x.req(`/api/bookings/${bId}/action`, {
    body: { action: "reject", reason: "该时段已满", t: await sign({ p: "haircut:merchant", bid: bId, shopId: "yintan-01" }) },
  });
  check("签名链接拒绝 → REJECTED", rej.json.booking?.status === "REJECTED");

  // 6. 定时任务接口鉴权
  const noAuth = await fetch(`${BASE}/api/cron/tick`);
  check("tick 无密钥 401", noAuth.status === 401);
  const tick = await fetch(`${BASE}/api/cron/tick`, { headers: { authorization: `Bearer ${process.env.CRON_SECRET}` } });
  check("tick 带密钥 200", tick.status === 200, await tick.text());

  // 7. 快进完成 → 评价（星级 + 追问感受）
  const ff = await m.req("/api/demo/fastforward", { body: { bookingId: bA.id, step: "complete" } });
  check("演示快进：完成服务", ff.json.ok === true);
  const rv = await a.req(`/api/bookings/${bA.id}/review`, { body: { rating: 5 } });
  check("五星评价写入", rv.json.ok === true);
  r = await a.chat("手艺好");
  check("评价感受被记录", r.text.includes("谢谢"), r.text);

  // 8. 通知记录（mock 通道）
  const db = new pg.Client(process.env.DATABASE_URL);
  await db.connect();
  const logs = await db.query(`SELECT event, channel, ok FROM "NotifyLog" ORDER BY "createdAt"`);
  const review = await db.query(`SELECT rating, comment FROM "Review" WHERE "bookingId" = $1`, [bA.id]);
  const events = new Set(logs.rows.map((l) => l.event));
  check("通知已投递（新预约/确认/拒绝/评价邀请）", ["merchant_new", "user_confirmed", "user_rejected", "user_review"].every((e) => events.has(e)), [...events].join(","));
  check("评价落库", review.rows[0]?.rating === 5 && review.rows[0]?.comment === "手艺好");

  // 9. 多店安全隔离：新建临时 B 店，验证错店落库拦截 & A 店店主无法越权操作 B 店预约
  await db.query(`
    INSERT INTO "Shop" (id, name, intro, address, lat, lng, phone, "openHours")
    VALUES ('yintan-02', '银滩二店', '测试门店', '银滩西区', 36.8, 121.6, '13800000002', '[["09:00","21:00"],["09:00","21:00"],["09:00","21:00"],["09:00","21:00"],["09:00","21:00"],["09:00","21:00"],["09:00","21:00"]]')
    ON CONFLICT (id) DO NOTHING;
    INSERT INTO "Stylist" (id, "shopId", name) VALUES ('st-02', 'yintan-02', '二店师傅') ON CONFLICT (id) DO NOTHING;
    INSERT INTO "Service" (id, "shopId", name, "durationMin", "priceCents", "defaultFor")
    VALUES ('svc-02', 'yintan-02', '二店洗剪吹', 30, 4800, ARRAY['any']) ON CONFLICT (id) DO NOTHING;
  `);

  const u2 = new Client();
  const u2Session = await u2.req("/api/session");
  const u2Id = u2Session.json.user.id;
  const u2Phone = phone();
  await u2.req("/api/sms/send", { body: { phone: u2Phone } });
  const startB2 = new Date(`${shTomorrow}T11:00:00+08:00`).toISOString();

  // 9a. A 店令牌混入 B 店服务项目 → 400 拦截
  const crossServiceToken = await sign({
    p: "haircut:proposal",
    uid: u2Id,
    shopId: "yintan-01",
    serviceId: "svc-02",
    startAt: startB2,
    people: 1,
    priceCents: 4800,
  });
  const crossServiceRes = await u2.req("/api/bookings", {
    body: { token: crossServiceToken, idempotencyKey: crypto.randomUUID(), agree: true, phone: u2Phone, code: "123456" },
  });
  check("跨店项目提案令牌被拦截 400", crossServiceRes.status === 400, JSON.stringify(crossServiceRes.json));

  // 9b. B 店合法提案令牌 → 必须落入 B 店，而不是默认 A 店
  const shopBToken = await sign({
    p: "haircut:proposal",
    uid: u2Id,
    shopId: "yintan-02",
    serviceId: "svc-02",
    startAt: startB2,
    people: 1,
    priceCents: 4800,
  });
  const shopBBook = await u2.req("/api/bookings", {
    body: { token: shopBToken, idempotencyKey: crypto.randomUUID(), agree: true, phone: u2Phone, code: "123456" },
  });
  const b2Id = shopBBook.json.booking?.id;
  const b2Row = b2Id ? await db.query(`SELECT "shopId" FROM "Booking" WHERE id = $1`, [b2Id]) : { rows: [] };
  check("B 店提案准确落入 B 店（yintan-02）", shopBBook.status === 200 && b2Row.rows[0]?.shopId === "yintan-02", b2Row.rows[0]?.shopId);

  // 9c. A 店店主尝试查看或确认 B 店预约 → 403 越权拦截，且工作台看不到 B 店订单
  const crossGet = await m.req(`/api/bookings/${b2Id}`);
  const crossAct = await m.req(`/api/bookings/${b2Id}/action`, { body: { action: "confirm" } });
  const mListAfter = await m.req("/api/merchant/bookings");
  const leakedInList = [...(mListAfter.json.pending ?? []), ...(mListAfter.json.confirmed ?? [])].some((x) => x.id === b2Id);
  check("A 店店主查看 B 店预约被拒 403", crossGet.status === 403, String(crossGet.status));
  check("A 店店主操作 B 店预约被拒 403", crossAct.status === 403, String(crossAct.status));
  check("A 店工作台不泄露 B 店预约", !leakedInList);

  // 9d. B 店店主绑定后，可看到并确认 B 店预约
  const m2 = new Client();
  const bind2 = await m2.req("/api/merchant/bind", { body: { token: await sign({ p: "haircut:bind", shopId: "yintan-02" }) } });
  const m2List = await m2.req("/api/merchant/bookings");
  const m2Conf = await m2.req(`/api/bookings/${b2Id}/action`, { body: { action: "confirm" } });
  check("B 店店主绑定并确认 B 店预约成功", bind2.json.ok === true && m2List.json.pending?.some((x) => x.id === b2Id) && m2Conf.json.booking?.status === "CONFIRMED");

  // 清理临时 B 店数据，保持本地库干净
  await db.query(`
    DELETE FROM "BookingEvent" WHERE "bookingId" IN (SELECT id FROM "Booking" WHERE "shopId" = 'yintan-02');
    DELETE FROM "Booking" WHERE "shopId" = 'yintan-02';
    DELETE FROM "Service" WHERE "shopId" = 'yintan-02';
    DELETE FROM "Stylist" WHERE "shopId" = 'yintan-02';
    DELETE FROM "Shop" WHERE id = 'yintan-02';
  `);
  await db.end();

  console.log(failures ? `\n❌ ${failures} 项失败` : "\n🎉 全部通过");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
