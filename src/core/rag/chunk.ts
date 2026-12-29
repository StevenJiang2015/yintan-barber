import { createHash } from "node:crypto";

export type MarkdownChunk = {
  heading: string;
  content: string;
  chunkIndex: number;
};

/** 计算文本 sha256 摘要，用于知识库文档幂等增量同步 */
export function hashContent(raw: string): string {
  return createHash("sha256").update(raw.trim(), "utf8").digest("hex");
}

/** 将过长段落按中文句号/换行平滑切分为 <= maxChars 的片段，带少量重叠防语义截断 */
function splitLongBlock(text: string, maxChars: number, overlapChars: number): string[] {
  const cleaned = text.trim();
  if (cleaned.length <= maxChars) return cleaned ? [cleaned] : [];

  const sentences = cleaned.split(/(?<=[。！？；\n])/u).filter((s) => s.trim());
  const chunks: string[] = [];
  let buf = "";

  for (const s of sentences) {
    if (s.length > maxChars) {
      if (buf.trim()) {
        chunks.push(buf.trim());
        buf = "";
      }
      const step = Math.max(1, maxChars - overlapChars);
      for (let i = 0; i < s.length; i += step) {
        const piece = s.slice(i, i + maxChars).trim();
        if (piece) chunks.push(piece);
        if (i + maxChars >= s.length) break;
      }
      continue;
    }

    if ((buf + s).length > maxChars && buf.trim()) {
      chunks.push(buf.trim());
      const tail = overlapChars > 0 ? buf.trim().slice(-overlapChars) : "";
      buf = `${tail}${s}`;
    } else {
      buf += s;
    }
  }

  if (buf.trim()) chunks.push(buf.trim());
  return chunks;
}

/**
 * Markdown 按标题层级（# / ## / ###）切分，每段严格控制在 maxChars（默认 300 字）以内。
 * 保留当前标题路径供搜索引用溯源与词法加权。
 */
export function splitMarkdown(raw: string, maxChars = 300, overlapChars = 30): MarkdownChunk[] {
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  const sections: { heading: string; body: string[] }[] = [];
  let currentHeading = "";
  let currentBody: string[] = [];

  const flush = () => {
    const text = currentBody.join("\n").trim();
    if (text) sections.push({ heading: currentHeading, body: [text] });
    currentBody = [];
  };

  for (const line of lines) {
    const match = /^(#{1,4})\s+(.+)$/.exec(line.trim());
    if (match) {
      flush();
      currentHeading = match[2].trim();
    } else {
      currentBody.push(line);
    }
  }
  flush();

  const out: MarkdownChunk[] = [];
  for (const sec of sections) {
    const pieces = splitLongBlock(sec.body.join("\n"), maxChars, overlapChars);
    for (const content of pieces) {
      out.push({ heading: sec.heading, content, chunkIndex: out.length });
    }
  }
  return out;
}

/**
 * 零依赖中文二元（Bigram）+ 英文数字词元抽取。
 * 相比重量级分词器，二元切片对地名、小区别名、配套关键词（如 供暖/早市/海景/电梯）召回极稳定。
 */
export function chineseBigrams(text: string): string[] {
  const normalized = text.toLowerCase();
  const tokens = new Set<string>();

  // 1. 英文与数字词元
  for (const m of normalized.matchAll(/[a-z0-9]{2,}/g)) {
    tokens.add(m[0]);
  }

  // 2. 连续汉字串切二元组（单字词也保留）
  for (const m of normalized.matchAll(/[\u4e00-\u9fff]+/gu)) {
    const seg = m[0];
    if (seg.length === 1) {
      tokens.add(seg);
      continue;
    }
    for (let i = 0; i < seg.length - 1; i++) {
      tokens.add(seg.slice(i, i + 2));
    }
  }

  return [...tokens];
}
