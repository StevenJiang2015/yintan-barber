import { deliver } from "./adapters/notifier";
import { db } from "./db";
import { env } from "./env";
import { GRACE_DAYS, resolveEntitlement } from "./plan";
import { consumeQuota } from "./quota";
import { shParts, todaySh } from "./time";

const DAY_MS = 24 * 3600 * 1000;
/** 到期前/后的提醒节点（daysLeft）：到期前 7/3/1 天、到期当天、宽限期最后一天、刚进入 LAPSED */
const REMIND_AT = new Set([7, 3, 1, 0, -(GRACE_DAYS - 1), -GRACE_DAYS]);

/** 纯函数：给定剩余天数返回提醒文案；不在提醒节点返回 null */
export function planReminderText(daysLeft: number, providerName: string): { title: string; detail: string } | null {
  if (!REMIND_AT.has(daysLeft)) return null;
  if (daysLeft > 0) return { title: "套餐即将到期", detail: `${providerName} 的年费套餐将在 ${daysLeft} 天后到期，请及时续费` };
  if (daysLeft === 0) return { title: "套餐今日到期", detail: `${providerName} 的年费套餐今天到期，已进入 ${GRACE_DAYS} 天宽限期（功能不受影响）` };
  if (daysLeft > -GRACE_DAYS) return { title: "宽限期明天结束", detail: `${providerName} 的套餐宽限期明天结束，之后将暂停新增房源与视频播放` };
  return { title: "套餐已暂停新增", detail: `${providerName} 的套餐已过期，新增房源与视频播放已暂停；已有订单与房源封面不受影响，续费后立即恢复` };
}

/**
 * 每日一次的套餐到期巡检（挂在 /api/cron/tick，上海时间 9 点后的首次 tick 执行）：
 * 给店长（OWNER 模板消息 / 商户电话短信 / 企微群机器人）发送到期提醒。
 */
export async function runPlanReminders(now = new Date()): Promise<{ ran: boolean; reminded: number }> {
  if (shParts(now).hh < 9) return { ran: false, reminded: 0 };
  const gate = await consumeQuota(`plan:patrol:${todaySh(now)}`, 1, 25 * 3600 * 1000);
  if (gate.count !== 1) return { ran: false, reminded: 0 };

  const providers = await db.provider.findMany({
    where: {
      planExpiresAt: {
        gte: new Date(now.getTime() - (GRACE_DAYS + 1) * DAY_MS),
        lte: new Date(now.getTime() + 8 * DAY_MS),
      },
    },
    select: {
      id: true,
      name: true,
      phone: true,
      wecomWebhook: true,
      plan: true,
      planExpiresAt: true,
      planOverrides: true,
      status: true,
      members: { where: { active: true, role: "OWNER" }, select: { openid: true }, take: 1 },
    },
  });

  let reminded = 0;
  for (const p of providers) {
    const ent = resolveEntitlement(p, now);
    if (ent.daysLeft === null) continue;
    const text = planReminderText(ent.daysLeft, p.name);
    if (!text) continue;
    await deliver(
      "plan.reminder",
      { openid: p.members[0]?.openid ?? null, phone: p.phone, wecomWebhook: p.wecomWebhook },
      { ...text, remark: `当前套餐：${p.plan}`, url: `${env().baseUrl}/rental?m=blocks` },
      { allChannels: true },
    );
    reminded += 1;
  }
  return { ran: true, reminded };
}
