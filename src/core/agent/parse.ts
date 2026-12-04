import { addDays, shParts, todaySh } from "../time";

// 通用中文日期/时间/人数解析（供场景规则引擎兜底使用；接入大模型后由模型输出 ISO 日期/时间，再由服务端校验）。
// 场景相关的默认规则（如“3点”默认下午）通过参数传入，不在核心中写死。

const CN: Record<string, number> = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };

export function cnNum(s: string): number | undefined {
  if (/^\d+$/.test(s)) return Number(s);
  if (s === "十") return 10;
  if (s.startsWith("十")) return 10 + (CN[s[1]] ?? 0);
  if (s.endsWith("十")) return (CN[s[0]] ?? 0) * 10;
  if (s.length === 3 && s[1] === "十") return (CN[s[0]] ?? 0) * 10 + (CN[s[2]] ?? 0);
  return s.length === 1 ? CN[s] : undefined;
}

const WEEK: Record<string, number> = { 日: 0, 天: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6 };

export function parseDate(text: string, now = new Date()): string | undefined {
  const today = todaySh(now);
  if (/大后天/.test(text)) return addDays(today, 3);
  if (/后天/.test(text)) return addDays(today, 2);
  if (/明天|明儿|明早/.test(text)) return addDays(today, 1);
  if (/今天|今儿|今晚|现在|马上/.test(text)) return today;

  const md = text.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]?/);
  if (md) {
    const { y, m } = shParts(now);
    const month = Number(md[1]);
    const year = month < m ? y + 1 : y;
    return `${year}-${String(month).padStart(2, "0")}-${md[2].padStart(2, "0")}`;
  }
  const wk = text.match(/(下)?(?:周|星期|礼拜)([一二三四五六日天])/);
  if (wk) {
    const cur = shParts(now).weekday;
    const target = WEEK[wk[2]];
    if (!wk[1]) return addDays(today, (target - cur + 7) % 7);
    // “下周X”：下一个以周一开始的自然周中的周X
    const toNextMonday = (1 - cur + 7) % 7 || 7;
    return addDays(today, toNextMonday + ((target + 6) % 7));
  }
  const d = text.match(/(\d{1,2})\s*[号日]/);
  if (d) {
    const { y, m, d: cd } = shParts(now);
    const day = Number(d[1]);
    const [yy, mm] = day >= cd ? [y, m] : m === 12 ? [y + 1, 1] : [y, m + 1];
    return `${yy}-${String(mm).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  }
  return undefined;
}

export type ParseTimeOptions = {
  /** 没有“上午/下午”等提示时，落在该区间的小时按下午处理（如理发店场景 {from:1,to:8}：“3点”→15:00）。不传则不做推断。 */
  ambiguousPm?: { from: number; to: number };
};

export function parseTime(text: string, opts: ParseTimeOptions = {}): string | undefined {
  const hm = text.match(/(\d{1,2})[:：](\d{2})/);
  let h: number | undefined;
  let m = 0;
  if (hm) {
    h = Number(hm[1]);
    m = Number(hm[2]);
  } else {
    // 分钟：数字（后面不能紧跟“个/人/位”，避免把“5点1个人”读成 5:01）或中文数字 + “分”
    const t = text.match(/([零一二两三四五六七八九十\d]{1,3})\s*[点时](?:\s*(半|一刻|三刻|(\d{1,2})(?!\d|\s*[个人位])\s*分?|([零一二三四五六七八九十]{1,3})\s*分))?/);
    if (!t) return undefined;
    h = cnNum(t[1]);
    if (t[2] === "半") m = 30;
    else if (t[2] === "一刻") m = 15;
    else if (t[2] === "三刻") m = 45;
    else if (t[3]) m = Number(t[3]);
    else if (t[4]) m = cnNum(t[4]) ?? 0;
  }
  if (h === undefined || h > 23 || m > 59) return undefined;
  const pm = /下午|晚上|傍晚|今晚/.test(text);
  const noon = /中午/.test(text);
  if (pm && h < 12) h += 12;
  else if (noon && h < 6) h += 12;
  else if (opts.ambiguousPm && !/上午|早上|早晨|明早/.test(text) && h >= opts.ambiguousPm.from && h <= opts.ambiguousPm.to) h += 12;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function parsePeople(text: string): number | undefined {
  const p = text.match(/([一两二三四五六七八九十\d]{1,2})\s*(?:个人|个|人|位)/);
  if (p) return cnNum(p[1]);
  if (/我自己|就我|一个人|本人/.test(text)) return 1;
  if (/我们俩|我俩|我和|和我|带着/.test(text)) return 2;
  return undefined;
}

export function parseGender(text: string): "male" | "female" | undefined {
  if (/女士|女生|女孩|女的|老伴|老婆|妈妈|女儿|媳妇|女/.test(text)) return "female";
  if (/男士|男生|男孩|男的|老公|爸爸|儿子|男/.test(text)) return "male";
  return undefined;
}
