import "dotenv/config";
import assert from "node:assert/strict";
import test from "node:test";

process.env.DATABASE_URL ||= "postgresql://postgres:postgres@localhost:54329/yintan";
process.env.SESSION_SECRET ||= "test-session-secret-0123456789abcdef";
process.env.TOKEN_SECRET ||= "test-token-secret-0123456789abcdef01";
process.env.CRON_SECRET ||= "test-cron-secret";

import { db } from "../src/core/db";
import { getViewingSchedule, isViewingSlotInGrid } from "../src/scenes/rental/domain/viewing";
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

test.after(async () => {
  await db.$disconnect();
});
