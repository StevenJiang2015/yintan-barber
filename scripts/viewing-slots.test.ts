import "dotenv/config";
import assert from "node:assert/strict";
import test from "node:test";

process.env.DATABASE_URL ||= "postgresql://postgres:postgres@localhost:54329/yintan";
process.env.SESSION_SECRET ||= "test-session-secret-0123456789abcdef";
process.env.TOKEN_SECRET ||= "test-token-secret-0123456789abcdef01";
process.env.CRON_SECRET ||= "test-cron-secret";

import { db } from "../src/core/db";
import { mergeFullDateRanges } from "../src/scenes/rental/domain/availability";
import { getViewingSchedule, isViewingSlotInGrid, summarizeDaySlots } from "../src/scenes/rental/domain/viewing";
import { rentalScene, resolveRentalScope } from "../src/scenes/rental";
import { checkViewingSlotsTool } from "../src/scenes/rental/tools";
import { groupSlotsByPeriod } from "../src/scenes/rental/ui/PickerCards";

const mk = (times: string[]) => times.map((time) => ({ time, available: true }));

test("groupSlotsByPeriod：按上午/下午/晚上分组，不丢任何时间点，空分组隐藏", () => {
  const all = mk(["09:00", "11:30", "12:00", "14:30", "17:30", "18:00", "19:30"]);
  const groups = groupSlotsByPeriod(all);
  assert.deepEqual(groups.map((g) => g.label), ["上午", "下午", "晚上"]);
  assert.equal(groups.flatMap((g) => g.slots).length, all.length, "分组后总数不变（不再截断为 12 个）");
  assert.deepEqual(groups[1].slots.map((s) => s.time), ["12:00", "14:30", "17:30"]);
  assert.deepEqual(groupSlotsByPeriod(mk(["09:00", "10:30"])).map((g) => g.label), ["上午"]);
  assert.deepEqual(groupSlotsByPeriod([]), []);
});

test("看房时段：实地与视频共用同一组时间点（09:00–18:00 窗口最后一格均为 17:00，共 17 个）", async () => {
  const staff = await db.viewingStaff.findFirstOrThrow({ where: { active: true } });
  const prop = await db.property.findFirstOrThrow({ where: { providerId: staff.providerId, active: true }, select: { id: true } });
  const [person, video] = await Promise.all(
    (["IN_PERSON", "VIDEO"] as const).map((mode) => getViewingSchedule({ propertyId: prop.id, providerId: staff.providerId, mode })),
  );
  const a = person.schedule[1]; // 明天：整天都在未来，不受「提前 30 分钟」影响
  const b = video.schedule[1];
  assert.deepEqual(a.slots.map((s) => s.time), b.slots.map((s) => s.time), "两种方式时间点完全一致");
  assert.deepEqual(a.slots.map((s) => s.available), b.slots.map((s) => s.available), "可约状态也一致");
  const hours = (staff.openHours as unknown as ([string, string] | null)[])[new Date(`${a.date}T00:00:00Z`).getUTCDay()];
  if (hours?.[0] === "09:00" && hours?.[1] === "18:00") {
    assert.equal(a.slots[0].time, "09:00");
    assert.equal(a.slots[a.slots.length - 1].time, "17:00");
    assert.equal(a.slots.length, 17);
  }
  assert.equal(person.defaultMode, "IN_PERSON");
  assert.equal(video.defaultMode, "VIDEO");
});

test("isViewingSlotInGrid：营业时间外、非半点、留不足 45 分钟、休息日均拒绝", () => {
  const hours = [null, ["09:00", "18:00"], ["09:00", "18:00"], ["09:00", "18:00"], ["09:00", "18:00"], ["09:00", "18:00"], ["09:00", "18:00"]];
  const monday = "2026-12-21"; // 周一
  const sunday = "2026-12-20"; // 周日（休息）
  assert.equal(isViewingSlotInGrid(hours, monday, "09:00"), true);
  assert.equal(isViewingSlotInGrid(hours, monday, "17:00"), true);
  assert.equal(isViewingSlotInGrid(hours, monday, "17:30"), false, "17:30 + 45 分钟 超出 18:00");
  assert.equal(isViewingSlotInGrid(hours, monday, "08:30"), false);
  assert.equal(isViewingSlotInGrid(hours, monday, "10:15"), false, "不对齐 30 分钟步长");
  assert.equal(isViewingSlotInGrid(hours, sunday, "10:00"), false);
  assert.equal(isViewingSlotInGrid("bad", monday, "17:00"), true, "无效营业时间配置回退到默认 09:00–18:00");
});

const slot = (time: string, available: boolean) => ({ time, available });

test("summarizeDaySlots：把一天压缩成连续可约区间 + 不可约清单（还原「被占用后有缺口」的场景）", () => {
  // 复现：明天 09:00–16:00 可约，16:30 与 17:00 因已有 17:00 预约不可约
  const times = Array.from({ length: 17 }, (_, i) => {
    const m = 9 * 60 + i * 30;
    return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  });
  const day = times.map((t) => slot(t, t <= "16:00"));
  assert.deepEqual(summarizeDaySlots(day), {
    freeCount: 15,
    totalSlots: 17,
    freeRanges: ["09:00–16:00"],
    unavailableTimes: ["16:30", "17:00"],
  });
  // 中间有缺口：拆成两段；孤立的一格只写单个时间
  assert.deepEqual(summarizeDaySlots([slot("09:00", true), slot("09:30", true), slot("10:00", false), slot("10:30", true)]).freeRanges, ["09:00–09:30", "10:30"]);
  assert.deepEqual(summarizeDaySlots([slot("09:00", false)]), { freeCount: 0, totalSlots: 1, freeRanges: [], unavailableTimes: ["09:00"] });
  assert.deepEqual(summarizeDaySlots([]).freeRanges, []);
});

test("mergeFullDateRanges：把已满日期合并成连续区间，空房日不计入", () => {
  const cal = [
    ["2026-12-21", 1],
    ["2026-12-22", 0],
    ["2026-12-23", 0],
    ["2026-12-24", 2],
    ["2026-12-25", 0],
  ].map(([date, availableUnits]) => ({ date: date as string, availableUnits: availableUnits as number }));
  assert.deepEqual(mergeFullDateRanges(cal), ["2026-12-22~2026-12-23", "2026-12-25"]);
  assert.deepEqual(mergeFullDateRanges([]), []);
});

test("checkViewingSlots 工具结果：返回未来 7 天完整摘要，不再有被截断的 sampleTimes", async () => {
  const user = await db.user.create({ data: {} });
  try {
    const ctx = await rentalScene.loadContext(user, {}, resolveRentalScope({ city: "yintan" }));
    const res = await checkViewingSlotsTool.execute(ctx, { propertyId: "prop-hj-2b-warm", intent: "SALE" });
    const r = res.result as { days: Array<Record<string, unknown>>; note: string; availableDays?: unknown };
    assert.equal(r.days.length, 7, "7 天全部返回（含已满的日期）");
    assert.equal(r.availableDays, undefined);
    for (const d of r.days) {
      assert.ok(!("sampleTimes" in d));
      assert.equal(typeof d.freeCount, "number");
      assert.ok(Array.isArray(d.freeRanges) && Array.isArray(d.unavailableTimes));
    }
    assert.match(r.note, /完整/);
    const card = res.cards?.[0] as { schedule: Array<{ date: string; slots: { available: boolean }[] }> };
    // 摘要里的可约数必须与卡片上的网格一致（卡片与文字同源）
    r.days.forEach((d, i) => assert.equal(d.freeCount, card.schedule[i].slots.filter((s) => s.available).length));
  } finally {
    await db.user.delete({ where: { id: user.id } }).catch(() => {});
  }
});

test("系统提示词：包含「只能引用 freeRanges / fullDateRanges」的硬规则", async () => {
  const user = await db.user.create({ data: {} });
  try {
    const ctx = await rentalScene.loadContext(user, {}, resolveRentalScope({ city: "yintan" }));
    const prompt = rentalScene.systemPrompt(ctx);
    assert.match(prompt, /freeRanges/);
    assert.match(prompt, /fullDateRanges/);
    assert.match(prompt, /proposed=true/);
  } finally {
    await db.user.delete({ where: { id: user.id } }).catch(() => {});
  }
});

test.after(async () => {
  await db.$disconnect();
});
