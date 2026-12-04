import OpenAI from "openai";
import { db } from "../db";
import { env } from "../env";
import type { Card, ChatAction, StreamEvent } from "../cards";
import { addDays, dayLabel, nowContext, todaySh } from "../time";
import { hoursText } from "../shop";
import { checkDate } from "../booking/availability";
import { executors, toolDefs, toStyleItem, type ToolCtx, type ToolOutput } from "./tools";
import { parseDate, parseGender, parsePeople, parseTime } from "./parse";

export type Turn = { content: string; cards: Card[]; suggestions: string[] };
export type Emit = (e: StreamEvent) => void;

const FALLBACK_SUGGESTIONS = ["看发型", "我要预约", "门店信息"];
const LLM_TIMEOUT_MS = 20000;

/** 一轮对话的输出收集器：边生成边推送到前端，结束后整体入库 */
class Out {
  turn: Turn = { content: "", cards: [], suggestions: [] };
  constructor(private emit: Emit) {}
  say(text: string) {
    this.turn.content += text;
    this.emit({ t: "text", d: text });
  }
  apply(o: ToolOutput) {
    for (const c of o.cards ?? []) {
      this.turn.cards.push(c);
      this.emit({ t: "card", d: c });
    }
    if (o.suggestions?.length) this.suggest(o.suggestions);
  }
  suggest(list: string[]) {
    this.turn.suggestions = list.slice(0, 4);
    this.emit({ t: "suggest", d: this.turn.suggestions });
  }
}

async function call(ctx: ToolCtx, out: Out, name: string, args: unknown = {}) {
  const o = await executors[name](ctx, args);
  out.apply(o);
  return o.result as Record<string, unknown>;
}

// ───────────────────────── 确定性通道（快捷按钮 / 卡片点击，不调用大模型） ─────────────────────────

export async function runAction(ctx: ToolCtx, action: ChatAction, emit: Emit): Promise<Turn> {
  const out = new Out(emit);
  switch (action.type) {
    case "quick":
      if (action.name === "styles") {
        out.say("给你挑了几款店里的人气发型👇 点一下就能选中");
        await call(ctx, out, "searchStyles", {});
        out.suggest(["男士发型", "女士发型", "我要预约"]);
      } else if (action.name === "shop") {
        out.say("门店信息在这里，可以一键导航或拨号～");
        await call(ctx, out, "getShopInfo");
      } else if (action.name === "mine") {
        const r = await call(ctx, out, "getMyBookings");
        if (typeof r === "string" || !out.turn.cards.length) out.say("你还没有预约记录，要现在约一个吗？");
        else out.say("这是你最近的预约👇");
      } else {
        await askNext(ctx, out, "好的～");
      }
      break;
    case "show_styles":
      out.say(action.gender === "female" ? "女士发型推荐👇" : action.gender === "male" ? "男士发型推荐👇" : "发型推荐👇");
      await call(ctx, out, "searchStyles", { gender: action.gender });
      break;
    case "pick_style": {
      const style = await db.style.findFirst({ where: { id: action.styleId, shopId: ctx.shop.id, active: true }, include: { service: true } });
      if (!style) {
        out.say("这款暂时下架了，换一款看看？");
        await call(ctx, out, "searchStyles", {});
        break;
      }
      ctx.slots.styleId = style.id;
      await askNext(ctx, out, `好眼光！「${style.title}」${toStyleItem(style).priceText}。`);
      break;
    }
  }
  return out.turn;
}

/** 按草稿缺什么问什么，一次只问一项；齐了就出确认卡 */
async function askNext(ctx: ToolCtx, out: Out, prefix = "") {
  const s = ctx.slots;
  if (!s.date) {
    out.say(`${prefix}想约哪天呢？`);
    out.suggest(["今天", "明天", "后天"]);
    return;
  }
  if (!s.time) {
    const r = await executors.checkAvailability(ctx, { date: s.date, people: s.people });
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
  const proposal = await executors.prepareBooking(ctx, {});
  const err = (proposal.result as { error?: string }).error;
  if (err) {
    out.say(`${prefix}${err}`);
    s.time = undefined;
    if (s.date) out.apply(await executors.checkAvailability(ctx, { date: s.date, people: s.people }));
  } else {
    out.say(`${prefix}请核对下面的预约信息，没问题就点【确认预约】👇`);
    out.apply(proposal);
  }
}

// ───────────────────────── 规则引擎（LLM_MODE=mock，或大模型故障时降级） ─────────────────────────

export async function runMock(ctx: ToolCtx, text: string, emit: Emit): Promise<Turn> {
  const out = new Out(emit);
  const t = text.trim();
  const date = parseDate(t);
  const time = parseTime(t);
  const people = parsePeople(t);
  const gender = parseGender(t);

  if (/取消|不去了|我的预约|预约状态|进度|约上了吗/.test(t)) {
    await call(ctx, out, "getMyBookings");
    out.say(out.turn.cards.length ? "你最近的预约在这里，需要取消可以点卡片上的按钮。" : "你还没有预约记录哦。");
    return out.turn;
  }
  if (/地址|在哪|怎么走|导航|电话|营业|几点开|几点关|门店/.test(t)) {
    out.say(`我们营业时间 ${hoursText(ctx.shop.openHours)}，地址和电话在下面👇`);
    await call(ctx, out, "getShopInfo");
    return out.turn;
  }
  if (/多少钱|价格|价钱|收费|贵/.test(t)) {
    const services = await db.service.findMany({ where: { shopId: ctx.shop.id, active: true }, orderBy: { priceCents: "asc" } });
    out.say(`价格参考：${services.map((s) => `${s.name} ¥${s.priceCents / 100}起`).join("，")}。要看看发型吗？`);
    out.suggest(["看发型", "我要预约"]);
    return out.turn;
  }
  if (/^(我想)?改一下|修改预约/.test(t)) {
    out.say("想改哪一项？也可以直接说“改成明天下午4点”。");
    out.suggest(["换个时间", "改人数", "换个发型"]);
    return out.turn;
  }
  if (/改人数/.test(t) && !people) {
    ctx.slots.people = undefined;
    await askNext(ctx, out);
    return out.turn;
  }
  if (/换个时间|看看明天|看看后天/.test(t)) {
    ctx.slots.date = /后天/.test(t) ? addDays(todaySh(), 2) : /明天/.test(t) ? addDays(todaySh(), 1) : undefined;
    ctx.slots.time = undefined;
    await askNext(ctx, out, "没问题，");
    return out.turn;
  }
  const wantsStyles = /发型|看看|推荐|短发|长发|烫|染|寸头|造型|纹理|油头|剪个|适合/.test(t);
  const hasBookingInfo = !!(date || time || people) || /预约|约个|约一下|订/.test(t);

  if (wantsStyles && !hasBookingInfo) {
    const keywords = ["短发", "长发", "烫", "染", "寸头", "纹理", "清爽", "油头", "显年轻", "卷"].filter((k) => t.includes(k));
    out.say(gender === "female" ? "给你挑了几款女士发型👇" : gender === "male" ? "给你挑了几款男士发型👇" : "给你挑了几款👇 点一下就能选中");
    await call(ctx, out, "searchStyles", { gender, keywords });
    out.suggest(["我要预约", "查看全部发型"]);
    return out.turn;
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
      return out.turn;
    }
    await askNext(ctx, out, "好的，");
    return out.turn;
  }
  out.say("我是店里的预约助手，可以帮你看发型、约时间、问地址～试试点下面的按钮，或者直接说“明天下午3点两个人”。");
  out.suggest(FALLBACK_SUGGESTIONS);
  return out.turn;
}


// ───────────────────────── 大模型（阿里云百炼 qwen，OpenAI 兼容 + Function Calling） ─────────────────────────

function systemPrompt(ctx: ToolCtx) {
  const s = ctx.slots;
  return [
    `你是乳山银滩「${ctx.shop.name}」的 AI 预约助手。现在是 ${nowContext()}。`,
    `门店：${ctx.shop.address}；营业 ${hoursText(ctx.shop.openHours)}；电话 ${ctx.shop.phone}。`,
    `当前预约草稿：${JSON.stringify({ styleId: s.styleId, date: s.date, time: s.time, people: s.people, remark: s.remark })}`,
    "规则：",
    "1. 价格、时段、地址只能来自工具结果，禁止编造；不知道就说不知道并给出店铺电话。",
    "2. 用户提到日期/时间/人数/款式/备注时，先调用 updateBookingDraft 记录（日期换算成 YYYY-MM-DD，时间换算成 24 小时 HH:mm；“3点”这类模糊说法在理发场景默认下午）。",
    "3. 缺什么问什么，一次只问一项：缺日期给出日期选项；缺时间先调用 checkAvailability；缺人数用 suggestReplies 给出 1人/2人/3人。",
    "4. 日期、时间、人数齐全后调用 prepareBooking。你不能直接完成预约，只能让用户点确认卡上的【确认预约】。",
    "5. 想看发型时调用 searchStyles；问地址/价格调用 getShopInfo；问进度或想取消调用 getMyBookings。",
    "6. 回复口语化、亲切，不超过 60 字；卡片已经展示的信息不要再逐条复述。",
  ].join("\n");
}

function cardsNote(cards: Card[] | null | undefined) {
  if (!cards?.length) return "";
  return cards
    .map((c) => {
      if (c.type === "styles") return `[展示发型：${c.items.map((i) => `${i.title}(${i.id})`).join("、")}]`;
      if (c.type === "picked_style") return `[用户选中款式：${c.style.title}(${c.style.id})]`;
      if (c.type === "booking_confirm") return `[展示确认卡：${c.summary.startText} ${c.summary.people}人]`;
      if (c.type === "notice") return `[系统通知：${c.text}]`;
      if (c.type === "booking_status") return `[预约 ${c.booking.bookingNo}：${c.booking.startText} ${c.booking.statusText}]`;
      return `[${c.type}]`;
    })
    .join("");
}

export async function runLLM(ctx: ToolCtx, conversationId: string, text: string, emit: Emit): Promise<Turn> {
  const e = env();
  const client = new OpenAI({ apiKey: e.DASHSCOPE_API_KEY, baseURL: e.DASHSCOPE_BASE_URL, timeout: LLM_TIMEOUT_MS, maxRetries: 1 });
  const history = await db.message.findMany({ where: { conversationId }, orderBy: { createdAt: "desc" }, take: 16 });
  const messages: OpenAI.ChatCompletionMessageParam[] = [{ role: "system", content: systemPrompt(ctx) }];
  for (const m of history.reverse()) {
    const content = `${m.content ?? ""}${cardsNote(m.cards as Card[] | null)}`.trim();
    if (!content) continue;
    messages.push(m.role === "user" ? { role: "user", content } : { role: "assistant", content });
  }
  // 最后一条用户消息已在历史中（路由先入库），若没有则补上
  if (history.at(-1)?.role !== "user") messages.push({ role: "user", content: text });

  const out = new Out(emit);
  for (let round = 0; round < 4; round++) {
    const stream = await client.chat.completions.create({ model: e.LLM_MODEL, messages, tools: toolDefs, stream: true });
    let content = "";
    const calls: { id: string; name: string; args: string }[] = [];
    for await (const chunk of stream) {
      const delta = chunk.choices[0]?.delta;
      if (!delta) continue;
      if (delta.content) {
        content += delta.content;
        out.say(delta.content);
      }
      for (const tc of delta.tool_calls ?? []) {
        const slot = (calls[tc.index] ??= { id: "", name: "", args: "" });
        if (tc.id) slot.id = tc.id;
        if (tc.function?.name) slot.name += tc.function.name;
        if (tc.function?.arguments) slot.args += tc.function.arguments;
      }
    }
    if (!calls.length) break;
    messages.push({
      role: "assistant",
      content: content || null,
      tool_calls: calls.map((c) => ({ id: c.id, type: "function" as const, function: { name: c.name, arguments: c.args || "{}" } })),
    });
    for (const c of calls) {
      let result: unknown;
      try {
        const exec = executors[c.name];
        if (!exec) throw new Error(`未知工具 ${c.name}`);
        const o = await exec(ctx, JSON.parse(c.args || "{}"));
        out.apply(o);
        result = o.result;
      } catch (err) {
        result = { error: err instanceof Error ? err.message : String(err) };
      }
      messages.push({ role: "tool", tool_call_id: c.id, content: JSON.stringify(result) });
    }
  }
  if (!out.turn.content && !out.turn.cards.length) out.say("我在呢，想看发型还是直接约时间？");
  return out.turn;
}

/** 文本消息入口：优先大模型，失败时降级到规则引擎（保证 AI 故障时也能完成预约） */
export async function runText(ctx: ToolCtx, conversationId: string, text: string, emit: Emit): Promise<Turn> {
  const e = env();
  if (e.LLM_MODE === "dashscope" && e.DASHSCOPE_API_KEY) {
    try {
      return await runLLM(ctx, conversationId, text, emit);
    } catch (err) {
      console.error("[agent] LLM 调用失败，降级为规则引擎", err);
      emit({ t: "text", d: "（AI 繁忙，已切换为快捷模式）" });
    }
  }
  return runMock(ctx, text, emit);
}
