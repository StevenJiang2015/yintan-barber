import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ChatMarkdown } from "../src/components/chat/ChatMarkdown";

test("ChatMarkdown：渲染粗体、标题、列表、链接并过滤不安全协议", () => {
  const md = [
    "### 核心优势",
    "已为您更新备注：**“晚10分钟到”**，详见 `RV261225963E`。",
    "",
    "- 距离海边近",
    "- 带电梯供暖",
    "",
    "1. 第一步：确认时间",
    "2. 第二步：出发看房",
    "",
    "> 提示：请保持电话畅通",
    "",
    "[官网](https://example.com) 和 [危险](javascript:alert(1))",
  ].join("\n");

  const html = renderToStaticMarkup(createElement(ChatMarkdown, { text: md }));
  assert.ok(!html.includes("### "), "不应保留原始标题符号");
  assert.ok(!html.includes("**"), "不应保留原始粗体符号");
  assert.ok(html.includes("<strong"), "粗体应渲染为 <strong>");
  assert.ok(html.includes("<code"), "行内代码应渲染为 <code>");
  assert.ok(html.includes("<ul"), "无序列表应渲染为 <ul>");
  assert.ok(html.includes("<ol"), "有序列表应渲染为 <ol>");
  assert.ok(html.includes("<blockquote"), "引用应渲染为 <blockquote>");
  assert.ok(html.includes('href="https://example.com"'), "安全 https 链接应保留");
  assert.ok(!html.includes("javascript:"), "危险协议链接必须被拦截");
});
