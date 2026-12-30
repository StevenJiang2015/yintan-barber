# 多租户 Agentic AI 预约平台 · 单体 Agent 技术架构核验与工程质量评分报告

> **评估基线**：`main` 分支最新提交 `593635a`（2026-12-30，含旗舰场景 `rental` 与参考场景 `haircut` 双插件、视频录房/RAG/多租户商业化护栏、14 套自动化测试及 GitHub Actions CI）。
> **对比历史基线**：`feature/rental-v0` 提交 `13a8100`（早期理发单场景版本）。
> **范围说明**：本文聚焦单体 Agent 运行时架构（路由、有界循环、工具边界、记忆、验证护栏、可观测、成本控制与评测），兼顾已落地的双层混合 RAG 与多租户 SaaS 护栏；与收费上线运维视角互补见 [v0/ENGINEERING_SCORECARD.md](./v0/ENGINEERING_SCORECARD.md)。

---

## 一、结论：属于哪一种单体 Agent 架构

**一句话归类**：**「路由门控 + 有界 ReAct 工具循环 + 确定性事实/一致性双护栏 + 提案/提交（Propose–Commit）人机确认」的生产级混合架构**。按 Anthropic《Building Effective Agents》的分类，它刻意位于 **Workflow（确定性工作流）与 Agent（自主循环）之间**：大模型负责“理解与提议”，所有“核验、算价、并发防撞与落库”都交给确定性代码与数据库强约束。

| 归类维度 | 早期基线 (`13a8100`) | **当前 `main` (`593635a`)** | 源码证据 |
|---|---|---|---|
| 推理范式 | 原生 Function Calling 版 ReAct | **原生 Function Calling 版 ReAct + 双档模型路由**（`fast` / `main`，连续 2 次报错自动升档） | [runner.ts](../src/core/agent/runner.ts#L29-L38)、[client.ts](../src/core/llm/client.ts) |
| 循环与时限边界 | 4 轮 / 20s，末轮无强制收尾 | **有界 5 轮（末轮固定 `toolChoice: "none"` 强制文字收尾）**、整轮 40s 总时限（距超时不足 8s 切入收尾）、单工具 8s 超时、单轮输出上限 `450` tokens | `DEFAULT_MAX_ROUNDS = 5`、`TURN_TIMEOUT_MS = 40_000`、`WRAP_UP_RESERVE_MS = 8_000`、`SINGLE_TOOL_TIMEOUT_MS = 8_000`、`DEFAULT_MAX_OUTPUT_TOKENS = 450`（[runner.ts](../src/core/agent/runner.ts#L29-L38)） |
| 入口编排 | action / text 路由 + 拦截器 | **0-Token 快车道 + 多级路由**：UI 动作 → `runSceneAction`；高频短语 → `tryFastPath`；自由文本 → 分层 AI 配额扣减 → LLM → 洁净 `reset` 降级 `runFallback` | [runner.ts](../src/core/agent/runner.ts)、[chat.ts](../src/core/agent/chat.ts) |
| 行动权限 | `"read" \| "propose"` | **`"read" \| "draft" \| "propose"`**，编译期与启动校验彻底禁用写库工具 | [tool.ts](../src/core/agent/tool.ts#L8-L9) |
| 工具并发调度 | 同轮多 tool_calls 串行执行 | **`draft` 顺序 → `read` 并发（`Promise.allSettled` + 8s 超时）→ `propose` 顺序** | [runner.ts](../src/core/agent/runner.ts) |
| 输出侧护栏 | ❌ 缺失 | **双层输出护栏**：① V5a 确定性事实账本核验（`<1ms`、0 Token 核对金额与折扣）；② `reconcileTurn` 图文一致性纠错（撤回误报并补发可选卡） | [verify.ts](../src/core/agent/verify.ts)、[reconcile.ts](../src/scenes/rental/reconcile.ts) |
| 检索与知识 | 无 RAG | **双层混合 RRF RAG**（PG `Float[]` 余弦 + 中文 Bigram 词法融合 + metadata 硬过滤 + 置信度门控；价格/档期严禁入向量）+ **脱敏视频口播检索** | [search.ts](../src/core/rag/search.ts)、[media-ai.ts](../src/core/llm/media-ai.ts) |
| 落库方式 | HITL Propose–Commit（理发单场景） | **双场景 HITL Propose–Commit**（`rental` + `haircut`）+ 短时效 HS256 签名提案令牌 + **双 PostgreSQL GiST 排他约束** + `FOR UPDATE` 行锁 + `SKIP LOCKED` Outbox | [workflow.ts](../src/core/workflow.ts)、[jobs.ts](../src/core/jobs.ts) |
| 可观测与评测 | 仅 `console.error` + mock smoke | **`AgentTrace` 全链路账本**（Token / 缓存命中 / TTFT / 工具轮次与明细 / 核验结果 / 降级原因）+ **`AuditLog`** + **`eval:rental`** + **14 套自动化测试 & GitHub Actions CI** | [trace.ts](../src/core/llm/trace.ts)、[ci.yml](../.github/workflows/ci.yml)、[package.json](../package.json) |

```mermaid
flowchart LR
  subgraph Spectrum["Agent 自主度光谱"]
    direction LR
    W1["纯工作流<br/>Prompt Chaining"] --> W2["Routing 路由"] --> H["本项目（main）<br/>路由门控 + 有界 ReAct<br/>+ 双层输出护栏 + Propose-Commit"] --> A1["ReAct 自主循环"] --> A2["Plan-and-Execute"] --> A3["自主 Agent<br/>AutoGPT 类"]
  end
  style H fill:#0f766e,color:#fff
```

---

## 二、整体架构图（`main` 最新版）

```mermaid
flowchart TB
  IN["用户输入<br/>text 或 action"] --> GW

  subgraph GW["入口守卫与配额（V1）"]
    Z["Zod 信封校验 + actionSchema"]
    RL["X-Real-IP 原子限流 + 分层 AI 日配额"]
    MOD["moderateText（待接阿里云审核）"]
  end

  GW --> R{"路由 Router"}
  R -->|"action（卡片/按钮）"| DET["确定性通道 runSceneAction<br/>0 Token / skipEmbed"]
  R -->|"text"| FP{"快车道 / 拦截器"}
  FP -->|"命中"| SAVE
  FP -->|"未命中"| LLM

  subgraph LLM["有界 ReAct v2（5 轮 / 40s / 双档路由）"]
    direction TB
    SP["Prompt Cache 拆分：<br/>staticPrefix + dynamicTail"] --> M["qwen-turbo / qwen-plus<br/>（2 次报错自动升档）"]
    M -->|"tool_calls"| EX["分类调度器：<br/>draft 顺序 → read 并发 → propose 顺序<br/>（stripNullish + Zod 校验 V2）"]
    EX -->|"role:tool 结果 / 错误 / 事实登记"| M
    M -->|"末轮 toolChoice=none / 无 tool_calls"| V5["V5a 事实账本核验 (<1ms)<br/>+ reconcileTurn 图文一致性纠错"]
  end

  LLM -->|"超时 / 异常"| FB["洁净 reset 降级<br/>runFallback（skipEmbed）"]

  subgraph MEM["记忆与检索系统"]
    WM["工作记忆 ctx.slots<br/>（按 scopeKey 租户隔离）"]
    STM["短期记忆（滑动窗口 + 摘要 + 卡片压缩）"]
    EVT["事件记忆 role=event"]
    RAG["Hybrid RRF RAG<br/>（仅语义/口播，不含价格与档期）"]
    LTM["长期记忆（业务表 + 强外键地理主数据）"]
  end

  EX <--> WM
  EX --> RAG
  EX --> LTM
  SP --- WM
  SP --- STM

  EX -->|"propose 工具"| PROP["HS256 签名提案卡<br/>（V3/V4）"]
  PROP --> USER["用户点击确认<br/>（HITL V5）"]
  USER --> COMMIT["确定性接口验签/幂等/配额锁<br/>（V6/V7）"]
  COMMIT --> WF["双 GiST 排他约束 + 状态机 + Outbox<br/>（V8）"]
  WF --> EVT

  DET & V5 & FB --> TRACE["AgentTrace 账本落库<br/>（Token / Cache / TTFT / Tools）"]
  TRACE --> SAVE["持久化 slots + 回复"]
```

---

## 三、规划与工具编排（演进亮点）

1. **SOP 内嵌 + 状态外置（无需独立 Planner）**：预约属于 3–5 步短流程，用结构化 `slots` + Prompt SOP + 工具返回的 `missing` / 备选时段引导，避免了独立 Plan-and-Execute 规划器带来的额外延迟、Token 与计划漂移。
2. **强制文字收尾轮**：修复了早期“最后一轮仍调用 tool_calls 导致无总结回复”的缺陷——`runner.ts` 在第 5 轮或距 40s 总时限不足 8s 时强制传 `toolChoice: "none"`，确保用户总能拿到完整总结。
3. **视图与推理分离 + 完整同源摘要**：工具返回值拆分为 `{ result, cards, suggestions, facts }`，卡片直推前端、精简结构化摘要给模型、`facts` 登记入账本。房产看房与入住日历工具均返回完整区间摘要（`freeRanges` / `fullDateRanges`），从源头对齐模型转述与前端卡片。
4. **错误自纠与自动升档**：顶层 `null` 字段先经 `stripNullishFields` 清洗再进 Zod，报错以结构化 `{ error }` 回填模型自纠；轻量档连续报错达到 `FAST_MODEL_UPGRADE_ERRORS = 2` 自动升档主力模型。
5. **Prompt Cache 前缀拆分**：系统提示词拆分为固定规则 `staticPrefix` 与动态会话记忆 `dynamicTail`，最大化前缀缓存命中率。

---

## 四、记忆与 RAG 检索系统

| 层级 | 当前实现 | 关键保障 |
|---|---|---|
| **工作记忆** | `ctx.slots`（持久化于 `Conversation.slots`） | 按 `(userId, sceneId, scopeKey)` 隔离同城聚合态与商户私域态 |
| **短期情景记忆** | 滑动消息窗口 + 会话摘要 + 卡片摘要压缩 | 仅在真实 LLM 轮次刷新摘要，避免降级路径产生额外调用 |
| **事件记忆** | `role: "event"` 业务状态事件 | 提交、确认、拒绝、超时、完成均回写，保证 AI 视角与真实订单一致 |
| **语义 RAG 记忆** | `KnowledgeDoc / Chunk` + `PropertyMedia.transcript`（脱敏口播） | PG `Float[]` 余弦 + 中文 Bigram RRF 融合排序 + 元数据硬过滤 + `grounded` 门控；**严禁价格与实时档期入向量** |
| **长期交易记忆** | 业务关系表 + 共享 `City/District/Community` 主数据 | 通过工具按需 SQL 实时检索，绝不把易变数据塞进上下文 |

---

## 五、纵深防御验证系统（V1–V8）

| 层 | 阶段 | 当前校验机制 | 位置 |
|---|---|---|---|
| V1 | 输入与配额 | Zod 信封校验、`actionSchema`、`X-Real-IP` 原子限流、分层 AI 日配额（单用户 / 单 IP / 全局）、`moderateText`（⚠️ 仍为长度占位） | [chat.ts](../src/core/agent/chat.ts)、[quota.ts](../src/core/quota.ts)、[moderation.ts](../src/core/adapters/moderation.ts) |
| V2 | 工具参数 | `stripNullishFields` → 单源 Zod→JSON Schema 校验 → 错误回填自纠 | [tool.ts](../src/core/agent/tool.ts) |
| V3 | 工具业务预检 | 租户归属、日期合法、人数/时长上限、软约束零结果自动松绑 | `src/scenes/*/tools.ts` |
| V4 | 提案生成 | 服务端重算价格与空闲时段，签发短时效 `HS256` 提案令牌 | `src/scenes/*/domain/` |
| **V5a** | **输出侧事实与一致性护栏** | **确定性事实账本核验（`<1ms`、0 Token 核对金额/折扣）+ `reconcileTurn` 图文一致性纠错** | [verify.ts](../src/core/agent/verify.ts)、[reconcile.ts](../src/scenes/rental/reconcile.ts) |
| V5b | 人机确认（HITL） | 用户点击确认卡（首次需手机号校验） | 前端确认卡 |
| V6 | 提交前 | 幂等键、验签且 `uid` 一致、时间未过、跨租户与套餐配额校验 | `src/scenes/*/domain/` |
| V7 | 落库并发 | 事务内 **`FOR UPDATE` 行锁 + 双 PostgreSQL GiST 排他约束**（防撞单/超卖） | [workflow.ts](../src/core/workflow.ts) |
| V8 | 状态流转与异步 | 执行者 RBAC 校验、`AuditLog` 越权留痕、状态机守卫、`SKIP LOCKED` Outbox 队列 | [provider.ts](../src/core/provider.ts)、[jobs.ts](../src/core/jobs.ts) |

---

## 六、与主流单体 Agent 架构的逐项对比

| 主流组件 / 模式 | 业界典型实现 | 当前 `main` (`593635a`) | 评价 |
|---|---|---|---|
| **Augmented LLM** | LangChain Agent / Assistants | 自研最小运行时（零重型框架依赖） | ✅ 轻量、可控、易评测 |
| **ReAct 循环** | 文本协议 / 无界循环 | 原生 Function Calling + 有界 5 轮 + 强制收尾 | ✅ 彻底解决末轮悬空 |
| **Routing & Cost** | LLM 分类器路由 | 0-Token 快车道 + 双档模型路由 + Prompt Cache 拆分 + `skipEmbed` | ✅ 生产级成本治理 |
| **Parallelization** | 并发调用工具 | `draft` 顺序 → `read` 并发（8s 超时）→ `propose` 顺序 | ✅ 安全且低延迟 |
| **Evaluator-Optimizer / Output Check** | 独立 LLM Critic | **V5a 确定性事实账本（<1ms）+ `reconcileTurn` 一致性纠错** | ✅ 比 LLM Critic 更快更便宜 |
| **Human-in-the-Loop** | 框架 interrupt | 零写库工具 + `HS256` 签名提案卡 + 人工点击 | ✅ 优于多数框架默认方案 |
| **Hybrid RAG** | 向量库 + BM25 | PG `Float[]` 余弦 + 中文 Bigram RRF + 语义/交易分离 | ✅ 零扩展开箱即跑 |
| **确定性执行层** | 常被忽略 | 双 GiST 约束 + 行锁状态机 + `SKIP LOCKED` Outbox | ✅ 本项目最大护城河 |
| **可观测性** | LangSmith / Langfuse | 自建 `AgentTrace` 账本 + `AuditLog` + `costMicroCny`/`extractMs` | ✅ 核心字段齐备（缺大盘） |
| **评测与 CI** | Eval 数据集 + 回归门禁 | `eval:rental` + **14 套自动化测试** + GitHub Actions CI（PG 17） | ✅ 闭环完整（缺浏览器 E2E） |
| **内容安全 Guardrail** | NeMo / 云审核 API | Zod + 限流 + `moderateText`（仅 `>500` 字长度拦截） | ⚠️ 待接入阿里云文本审核 |

---

## 七、Agentic 应用工程质量多维评分（`13a8100` → `593635a`）

评分基准 0–10 分，对比三个参照：**典型 Demo**、**典型生产框架应用**、**业界标杆**。

| # | 维度 | 基线 (`13a8100`) | **当前 (`593635a`)** | 变化 | 典型 Demo | 典型生产框架 | 标杆 | 当前主要依据与剩余扣分 |
|---|---|:---:|:---:|:---:|:---:|:---:|:---:|---|
| 1 | 安全与权限边界 | 9.5 | **9.5** | — | 3.0 | 6.0 | 9.5 | `read/draft/propose` 零写库工具；HS256 签名提案卡 + HITL。 |
| 2 | 执行层可靠性（事务、幂等、并发） | 9.5 | **9.5** | — | 2.0 | 6.0 | 9.0 | 双 PostgreSQL GiST 排他约束、`FOR UPDATE` 行锁、幂等键、`SKIP LOCKED` Outbox。 |
| 3 | 验证与护栏纵深 | 8.5 | **9.2** | **+0.7** | 2.0 | 5.0 | 9.0 | 新增 V5a 确定性事实账本核验 + `reconcileTurn` 图文纠错 + 完整同源工具摘要。**扣分**：`moderateText` 仍为长度占位。 |
| 4 | 架构分层与可扩展性 | 9.0 | **9.3** | **+0.3** | 3.0 | 6.0 | 9.0 | 同一 `src/core` 真落地 `rental` + `haircut` 双插件，ESLint 强制单向边界，无业务耦合。 |
| 5 | 规划与工具编排 | 7.5 | **8.8** | **+1.3** | 4.0 | 7.0 | 9.0 | 5 轮有界循环 + 末轮强制 `toolChoice: "none"` + `read` 并发 + 双档路由自动升档。 |
| 6 | 记忆设计 | 7.5 | **8.2** | **+0.7** | 3.0 | 6.0 | 8.5 | 按 `scopeKey` 隔离会话、共享地理 + 混合 RRF RAG、摘要压缩与 `event` 记忆齐全；**扣分**：多轮完整工具轨迹保留在 `AgentTrace` 而非回放进消息上下文。 |
| 7 | 容错与降级 | 8.5 | **9.0** | **+0.5** | 2.0 | 5.0 | 8.5 | 40s 总时限 + 8s 收尾预留、异常洁净 `reset` 气泡、全功能 `runFallback` + `skipEmbed`。 |
| 8 | 成本与性能治理 | 4.5 | **8.5** | **+4.0** | 2.0 | 5.0 | 8.5 | `DEFAULT_MAX_OUTPUT_TOKENS = 450`、分层 AI 日配额、Prompt Cache 拆分、双档路由、`skipEmbed`、视频 CDN 三层护栏。**扣分**：阿里云控制台硬封顶待实操配置。 |
| 9 | 可观测性与审计 | 3.5 | **7.5** | **+4.0** | 1.0 | 6.5 | 9.0 | 落地 `AgentTrace` 账本（Token / 缓存 / TTFT / 工具 / 核验 / 降级）、`AuditLog`、草稿成本耗时落库。**扣分**：缺实时监控大盘与告警联动。 |
| 10 | 评测与质量保障 | 4.0 | **8.0** | **+4.0** | 1.0 | 5.0 | 8.5 | **14 套自动化测试**（`package.json` `npm test`）+ `eval:rental` 离线评测 + GitHub Actions CI（PG 17）。**扣分**：路由级与浏览器视频播放 E2E 待补。 |
| 11 | 多租户与规模化就绪 | 5.0 | **8.2** | **+3.2** | 1.0 | 5.0 | 8.5 | 聚合/私域双态隔离、RBAC 与顾问上限、三档套餐 7 天宽限、`X-Real-IP` PG 原子限流。**扣分**：套餐开通/续费仍为手工 SQL。 |
| 12 | 工程基础（类型、部署、文档） | 8.5 | **9.0** | **+0.5** | 4.0 | 6.5 | 8.5 | TypeScript + Zod 4 + 双语 README + CI + Vercel / Docker Compose 双部署与完备架构文档。 |

### 汇总得分

| 汇总项 | 基线 (`13a8100`) | **当前 (`593635a`)** | 变化 |
|---|:---:|:---:|:---:|
| **简单平均** | 7.1 | **8.7** | **+1.6** |
| **加权综合**（安全/执行层/验证 ×1.5；成本/可观测/评测 ×1.2；其余 ×1.0） | 7.2 | **8.8** | **+1.6** |
| 典型 Demo | 2.4 | 2.4 | — |
| 典型生产框架应用 | 5.8 | 5.8 | — |
| 业界标杆 | 8.8 | 8.8 | — |

```mermaid
xychart-beta
  title "Agent 架构各维度得分演进（基线 13a8100 vs 当前 main 593635a）"
  x-axis ["安全","执行层","验证","分层","规划","记忆","容错","成本","可观测","评测","多租户","基础"]
  y-axis "分数" 0 --> 10
  bar [9.5,9.5,8.5,9.0,7.5,7.5,8.5,4.5,3.5,4.0,5.0,8.5]
  bar [9.5,9.5,9.2,9.3,8.8,8.2,9.0,8.5,7.5,8.0,8.2,9.0]
```

---

## 八、结论与下一阶段建议

- **综合判断**：早期基线（7.2 分）在“怎么不出事”上已接近标杆，但运营侧（成本/可观测/评测/多租户）明显偏弱。当前 `main`（**8.8 分**）已系统性补齐这四块最大短板，**从“窄而深的单场景原型”演化为“可跨垂直场景复用、可收费、可评测的多租户 Agentic SaaS 架构”**。
- **仍可继续提升的 4 项（冲刺 9.2+）**：
  1. **内容安全审核实接**：用阿里云文本审核增强版替换 [moderation.ts](../src/core/adapters/moderation.ts) 中的长度占位校验。
  2. **可观测与运维大盘**：基于 `AgentTrace` 与 `/api/health` 补齐可视化看板、异常率告警与数据库备份恢复演练。
  3. **端到端测试补齐**：增加路由级 API 测试与浏览器播放/降级流程的 Playwright E2E 用例。
  4. **商业化运营后台**：将套餐开通、续费与加购额度从手工 SQL 升级为后台自助/审核操作，并落地产出级 CDN 离线日志按租户精准对账。
