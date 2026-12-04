import type { ToolDef } from "@/core/agent/tool";
import { parseDate, parseGender, parsePeople, parseTime } from "@/core/agent/parse";
import { db } from "@/core/db";
import type { TurnWriter } from "@/core/scene";
import { addDays, dayLabel, todaySh } from "@/core/time";
import type { HaircutAction, HaircutMessageCard as Card } from "./cards";
import { checkDate } from "./domain/availability";
import { hoursText } from "./domain/shop";
import { HAIRCUT_FALLBACK_SUGGESTIONS, type HaircutCtx } from "./prompt";
import {
  checkAvailabilityTool,
  getMyBookingsTool,
  getShopInfoTool,
  prepareBookingTool,
  searchStylesTool,
  toStyleItem,
} from "./tools";

async function invoke(tool: ToolDef<HaircutCtx, Card>, ctx: HaircutCtx, out: TurnWriter<Card>, args?: unknown) {
  const output = await tool.execute(ctx, args);
  out.apply(output);
  return output.result;
}

/** 理发店场景：没有“上午/下午”提示时，1–8 点按下午理解（“3点”→15:00） */
export const HAIRCUT_TIME_OPTIONS = { ambiguousPm: { from: 1, to: 8 } } as const;

// ───────────────────────── 评价追问拦截（打分后的单轮感受收集） ─────────────────────────

export async function interceptHaircutReview(ctx: HaircutCtx, text: string, out: TurnWriter<Card>): Promise<boolean> {
  const bookingId = ctx.slots.reviewBookingId;
  if (!bookingId) return false;
  ctx.slots.reviewBookingId = undefined;
  const skip = /^(跳过|不用了|算了|没有)$/.test(text.trim());
  if (!skip) await db.review.update({ where: { bookingId }, data: { comment: text.slice(0, 300) } });
  out.say(skip ? "好的，期待下次再见！" : "收到，谢谢你的反馈🙏 已转达给店家！");
  return true;
}

// ───────────────────────── 确定性通道（按钮与卡片动作，不调用大模型） ─────────────────────────

export async function runHaircutAction(ctx: HaircutCtx, action: HaircutAction, out: TurnWriter<Card>): Promise<void> {
  switch (action.type) {
    case "quick":
      if (action.name === "styles") {
        out.say("给你挑了几款店里的人气发型👇 点一下就能选中");
        await invoke(searchStylesTool, ctx, out, {});
        out.suggest(["男士发型", "女士发型", "我要预约"]);
      } else if (action.name === "shop") {
        out.say("门店信息在这里，可以一键导航或拨号～");
        await invoke(getShopInfoTool, ctx, out);
      } else if (action.name === "mine") {
        const r = await invoke(getMyBookingsTool, ctx, out);
        if (typeof r === "string" || !out.turn.cards.length) out.say("你还没有预约记录，要现在约一个吗？");
        else out.say("这是你最近的预约👇");
      } else {
        await askNext(ctx, out, "好的～");
      }
      break;
    case "show_styles":
      out.say(action.gender === "female" ? "女士发型推荐👇" : action.gender === "male" ? "男士发型推荐👇" : "发型推荐👇");
      await invoke(searchStylesTool, ctx, out, { gender: action.gender });
      break;
    case "pick_style": {
      const style = await db.style.findFirst({
        where: { id: action.styleId, shopId: ctx.shop.id, active: true },
        include: { service: true },
      });
      if (!style) {
        out.say("这款暂时下架了，换一款看看？");
        await invoke(searchStylesTool, ctx, out, {});
        break;
      }
      ctx.slots.styleId = style.id;
      await askNext(ctx, out, `好眼光！「${style.title}」${toStyleItem(style).priceText}。`);
      break;
    }
  }
}

/** 按草稿缺什么问什么，一次只问一项；齐全后出确认卡 */
async function askNext(ctx: HaircutCtx, out: TurnWriter<Card>, prefix = "") {
  const s = ctx.slots;
  if (!s.date) {
    out.say(`${prefix}想约哪天呢？`);
    out.suggest(["今天", "明天", "后天"]);
    return;
  }
  if (!s.time) {
    const r = await checkAvailabilityTool.execute(ctx, { date: s.date, people: s.people });
    const free = ((r.result as { freeTimes?: string[] }).freeTimes ?? []).length;
    out.say(free ? `${prefix}${dayLabel(s.date)}这些时间可以约，几点方便？` : `${prefix}${dayLabel(s.date)}已经约满了，换一天？`);
    out.apply(r);
    if (!free) s.date = undefined;
    return;
  }
  if (!s.people) {
    out.say(`${prefix}几位一起来？`);
    out.suggest(["1人", "2人", "3人"]);
    return;
  }
  const proposal = await prepareBookingTool.execute(ctx, {});
  const err = (proposal.result as { error?: string }).error;
  if (err) {
    out.say(`${prefix}${err}`);
    s.time = undefined;
    if (s.date) out.apply(await checkAvailabilityTool.execute(ctx, { date: s.date, people: s.people }));
  } else {
    out.say(`${prefix}请核对下面的预约信息，没问题就点【确认预约】👇`);
    out.apply(proposal);
  }
}

// ───────────────────────── 规则引擎（LLM_MODE=mock 或大模型故障时兜底） ─────────────────────────

export async function runHaircutFallback(ctx: HaircutCtx, text: string, out: TurnWriter<Card>): Promise<void> {
  const t = text.trim();
  const date = parseDate(t);
  const time = parseTime(t, HAIRCUT_TIME_OPTIONS);
  const people = parsePeople(t);
  const gender = parseGender(t);

  if (/取消|不去了|我的预约|预约状态|进度|约上了吗/.test(t)) {
    await invoke(getMyBookingsTool, ctx, out);
    out.say(out.turn.cards.length ? "你最近的预约在这里，需要取消可以点卡片上的按钮。" : "你还没有预约记录哦。");
    return;
  }
  if (/地址|在哪|怎么走|导航|电话|营业|几点开|几点关|门店/.test(t)) {
    out.say(`我们营业时间 ${hoursText(ctx.shop.openHours)}，地址和电话在下面👇`);
    await invoke(getShopInfoTool, ctx, out);
    return;
  }
  if (/多少钱|价格|价钱|收费|贵/.test(t)) {
    const services = await db.service.findMany({ where: { shopId: ctx.shop.id, active: true }, orderBy: { priceCents: "asc" } });
    out.say(`价格参考：${services.map((s) => `${s.name} ¥${s.priceCents / 100}起`).join("，")}。要看看发型吗？`);
    out.suggest(["看发型", "我要预约"]);
    return;
  }
  if (/^(我想)?改一下|修改预约/.test(t)) {
    out.say("想改哪一项？也可以直接说“改成明天下午4点”。");
    out.suggest(["换个时间", "改人数", "换个发型"]);
    return;
  }
  if (/改人数/.test(t) && !people) {
    ctx.slots.people = undefined;
    await askNext(ctx, out);
    return;
  }
  if (/换个时间|看看明天|看看后天/.test(t)) {
    ctx.slots.date = /后天/.test(t) ? addDays(todaySh(), 2) : /明天/.test(t) ? addDays(todaySh(), 1) : undefined;
    ctx.slots.time = undefined;
    await askNext(ctx, out, "没问题，");
    return;
  }
  const wantsStyles = /发型|看看|推荐|短发|长发|烫|染|寸头|造型|纹理|油头|剪个|适合/.test(t);
  const hasBookingInfo = !!(date || time || people) || /预约|约个|约一下|订/.test(t);

  if (wantsStyles && !hasBookingInfo) {
    const keywords = ["短发", "长发", "烫", "染", "寸头", "纹理", "清爽", "油头", "显年轻", "卷"].filter((k) => t.includes(k));
    out.say(gender === "female" ? "给你挑了几款女士发型👇" : gender === "male" ? "给你挑了几款男士发型👇" : "给你挑了几款👇 点一下就能选中");
    await invoke(searchStylesTool, ctx, out, { gender, keywords });
    out.suggest(["我要预约", "查看全部发型"]);
    return;
  }
  if (hasBookingInfo) {
    if (date) {
      ctx.slots.date = date;
      if (!time) ctx.slots.time = undefined;
    }
    if (time) ctx.slots.time = time;
    if (people) ctx.slots.people = people;
    if (gender) ctx.slots.gender = gender;
    const dateErr = date ? checkDate(ctx.shop, date) : null;
    if (dateErr) {
      out.say(`${dateErr}，换一天吧？`);
      ctx.slots.date = undefined;
      out.suggest(["今天", "明天", "后天"]);
      return;
    }
    await askNext(ctx, out, "好的，");
    return;
  }
  out.say("我是店里的预约助手，可以帮你看发型、约时间、问地址～试试点下面的按钮，或者直接说“明天下午3点两个人”。");
  out.suggest(HAIRCUT_FALLBACK_SUGGESTIONS);
}
