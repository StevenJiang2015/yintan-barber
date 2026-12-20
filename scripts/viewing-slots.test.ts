import "dotenv/config";
import assert from "node:assert/strict";
import test from "node:test";

process.env.DATABASE_URL ||= "postgresql://postgres:postgres@localhost:54329/yintan";
process.env.SESSION_SECRET ||= "test-session-secret-0123456789abcdef";
process.env.TOKEN_SECRET ||= "test-token-secret-0123456789abcdef01";
process.env.CRON_SECRET ||= "test-cron-secret";

import { db } from "../src/core/db";
import { getViewingSchedule } from "../src/scenes/rental/domain/viewing";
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

test("看房时段：09:00–18:00 窗口下，视频到 17:30、实地到 17:00，全部时间点都下发给卡片", async () => {
  const staff = await db.viewingStaff.findFirstOrThrow({ where: { active: true } });
  const prop = await db.property.findFirstOrThrow({ where: { providerId: staff.providerId, active: true }, select: { id: true } });
  for (const [mode, last, count] of [
    ["VIDEO", "17:30", 18],
    ["IN_PERSON", "17:00", 17],
  ] as const) {
    const res = await getViewingSchedule({ propertyId: prop.id, providerId: staff.providerId, mode });
    const day = res.schedule[1]; // 明天：整天都在未来，不受「提前 30 分钟」影响
    const hours = (staff.openHours as unknown as ([string, string] | null)[])[new Date(`${day.date}T00:00:00Z`).getUTCDay()];
    if (!hours || hours[0] !== "09:00" || hours[1] !== "18:00") continue; // 仅校验默认 09:00–18:00 的顾问
    assert.equal(day.slots[0].time, "09:00");
    assert.equal(day.slots[day.slots.length - 1].time, last);
    assert.equal(day.slots.length, count);
  }
});

test.after(async () => {
  await db.$disconnect();
});
