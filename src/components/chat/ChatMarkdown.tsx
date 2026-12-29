import { Fragment, type ReactNode } from "react";

const SAFE_LINK_RE = /^(?:https?:\/\/|\/|tel:|mailto:)/i;

/** 行内 Markdown 解析（纯 React 节点，零 dangerouslySetInnerHTML，天然防 XSS） */
function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  // 顺序：链接 [t](u) | 粗体 **t** | 粗体 __t__ | 行内代码 `c` | 斜体 *t*
  const re = /\[([^\]\n]+)\]\(([^)\s]+)\)|\*\*([^*\n]+)\*\*|__([^_\n]+)__|`([^`\n]+)`|\*([^*\n]+)\*/g;
  let last = 0;
  let idx = 0;
  let m: RegExpExecArray | null;

  while ((m = re.exec(text)) !== null) {
    if (m.index > last) {
      nodes.push(text.slice(last, m.index));
    }
    const key = `${keyPrefix}-${idx++}`;
    if (m[1] !== undefined && m[2] !== undefined) {
      const label = m[1];
      const href = m[2];
      if (SAFE_LINK_RE.test(href)) {
        const isExternal = /^https?:\/\//i.test(href);
        nodes.push(
          <a
            key={key}
            href={href}
            target={isExternal ? "_blank" : undefined}
            rel={isExternal ? "noopener noreferrer" : undefined}
            className="text-teal-700 underline underline-offset-2 hover:text-teal-800"
          >
            {renderInline(label, key)}
          </a>,
        );
      } else {
        nodes.push(label);
      }
    } else if (m[3] !== undefined || m[4] !== undefined) {
      nodes.push(
        <strong key={key} className="font-semibold text-gray-900">
          {m[3] ?? m[4]}
        </strong>,
      );
    } else if (m[5] !== undefined) {
      nodes.push(
        <code key={key} className="rounded bg-gray-100 px-1 py-0.5 font-mono text-[12.5px] text-teal-900">
          {m[5]}
        </code>,
      );
    } else if (m[6] !== undefined) {
      nodes.push(
        <em key={key} className="italic">
          {m[6]}
        </em>,
      );
    }
    last = re.lastIndex;
  }

  if (last < text.length) {
    nodes.push(text.slice(last));
  }
  return nodes;
}

/**
 * 轻量级、零依赖、XSS 安全的助手消息 Markdown 渲染器。
 * 支持标题、粗体/斜体、行内代码、安全链接、有序/无序列表、引用块、分割线与段落换行。
 */
export function ChatMarkdown({ text }: { text: string }) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // 分割线 --- / ***
    if (/^(-{3,}|\*{3,})$/.test(trimmed)) {
      blocks.push(<hr key={`hr-${i}`} className="my-2 border-gray-200/80" />);
      i += 1;
      continue;
    }

    // 标题 # / ## / ### / ####
    const heading = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (heading) {
      const level = heading[1].length;
      const cls =
        level === 1
          ? "text-[15px] font-bold text-gray-900"
          : level === 2
            ? "text-[14.5px] font-bold text-gray-900"
            : "text-[14px] font-semibold text-gray-900";
      blocks.push(
        <p key={`h-${i}`} className={cls}>
          {renderInline(heading[2], `h-${i}`)}
        </p>,
      );
      i += 1;
      continue;
    }

    // 引用块 >
    if (/^>\s?/.test(trimmed)) {
      const quoteLines: string[] = [];
      const start = i;
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
        i += 1;
      }
      blocks.push(
        <blockquote
          key={`q-${start}`}
          className="border-l-2 border-teal-600/50 pl-2.5 text-[13px] text-gray-600"
        >
          {quoteLines.map((ql, idx) => (
            <Fragment key={idx}>
              {idx > 0 && <br />}
              {renderInline(ql, `q-${start}-${idx}`)}
            </Fragment>
          ))}
        </blockquote>,
      );
      continue;
    }

    // 无序列表 - / * / •
    if (/^[-*•]\s+/.test(trimmed)) {
      const items: string[] = [];
      const start = i;
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*•]\s+/, ""));
        i += 1;
      }
      blocks.push(
        <ul key={`ul-${start}`} className="list-disc space-y-1 pl-4 marker:text-teal-700/70">
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item, `ul-${start}-${idx}`)}</li>
          ))}
        </ul>,
      );
      continue;
    }

    // 有序列表 1. / 2.
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      const start = i;
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ""));
        i += 1;
      }
      blocks.push(
        <ol key={`ol-${start}`} className="list-decimal space-y-1 pl-4 marker:text-teal-700/80">
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item, `ol-${start}-${idx}`)}</li>
          ))}
        </ol>,
      );
      continue;
    }

    // 普通段落（连续非空行用 <br /> 保留单换行）
    const paraLines: string[] = [];
    const start = i;
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !/^(-{3,}|\*{3,})$/.test(lines[i].trim()) &&
      !/^(#{1,4})\s+/.test(lines[i].trim()) &&
      !/^>\s?/.test(lines[i].trim()) &&
      !/^[-*•]\s+/.test(lines[i].trim()) &&
      !/^\d+\.\s+/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }
    blocks.push(
      <p key={`p-${start}`} className="break-words">
        {paraLines.map((pl, idx) => (
          <Fragment key={idx}>
            {idx > 0 && <br />}
            {renderInline(pl, `p-${start}-${idx}`)}
          </Fragment>
        ))}
      </p>,
    );
  }

  return <div className="space-y-1.5">{blocks}</div>;
}
