# 银滩理发预约 · 单体 Agent 技术架构核验与工程质量评分报告

> 依据：`feature/rental-v0` 分支 `13a8100` 的实际源码（`src/core/agent/*`、`src/core/{scene,conversation,workflow}.ts`、`src/scenes/haircut/*`）。第一至九节为架构核验，第十节为工程质量多维评分。
> 范围：RAG、多 Agent 当前业务不需要，不在对比范围内。

---

## 一、结论：属于哪一种单体 Agent 架构

**一句话归类**：**「路由门控 + 有界 ReAct 工具循环 + 提案/提交（Propose–Commit）人机确认」的混合架构**。按 Anthropic《Building Effective Agents》的说法，它处在 **Workflow（确定性工作流）与 Agent（自主循环）之间**：Agent 只做“理解 + 提议”，所有“决定”都交给确定性工作流。

| 归类维度 | 结论 | 源码证据 |
|---|---|---|
| 推理范式 | **ReAct（原生 Function Calling 版）**：思考隐含在模型内部，Act = tool_calls，Observe = role:tool 回填 | [runner.ts L71-L108](../src/core/agent/runner.ts#L71-L108) |
| 循环边界 | **有界**：最多 4 轮、20s 超时、1 次重试 | `MAX_TOOL_ROUNDS = 4`、`LLM_TIMEOUT_MS = 20000`（[runner.ts L11-L12](../src/core/agent/runner.ts#L11-L12)） |
| 入口编排 | **Routing 模式**：action → 确定性通道；text → 拦截器 → LLM → 规则降级 | [`runSceneText`](../src/core/agent/runner.ts#L114-L140)、[`handleChatTurn`](../src/core/agent/chat.ts#L54-L57) |
| 行动权限 | **只读 + 提议**，结构上没有写工具 | `ToolKind = "read" \| "propose"`（[tool.ts L8](../src/core/agent/tool.ts#L8)） |
| 落库方式 | **HITL Propose–Commit**：AI 签发 HMAC 提案 → 用户点击 → 确定性接口验签落库 | [`proposeBooking`](../src/scenes/haircut/domain/booking.ts#L34-L88)、[`createBooking`](../src/scenes/haircut/domain/booking.ts#L102-L182) |
| 不属于 | Plan-and-Execute（无显式规划器）、Reflexion（无自我批判轮）、Autonomous Agent（无开放目标）、多 Agent | — |

```mermaid
flowchart LR
  subgraph Spectrum["Agent 自主度光谱"]
    direction LR
    W1["纯工作流<br/>Prompt Chaining"] --> W2["Routing 路由"] --> H["本项目<br/>路由门控 + 有界 ReAct<br/>+ Propose-Commit"] --> A1["ReAct 自主循环"] --> A2["Plan-and-Execute"] --> A3["自主 Agent<br/>AutoGPT 类"]
  end
  style H fill:#0f766e,color:#fff
```

---

## 二、整体架构图（按 Agent 四大能力着色）

```mermaid
flowchart TB
  IN["用户输入<br/>text 或 action"] --> GW

  subgraph GW["入口守卫（验证 V1）"]
    Z["Zod 信封校验 + actionSchema"]
    RL["rateLimit 20次/分钟"]
    MOD["moderateText"]
  end

  GW --> R{"路由 Router"}
  R -->|"action（卡片/按钮）"| DET["确定性通道 runSceneAction<br/>0 Token"]
  R -->|"text"| INT{"interceptText<br/>评价追问拦截"}
  INT -->|"命中"| SAVE
  INT -->|"未命中"| LLM

  subgraph LLM["有界 ReAct 循环（规划 + 工具）"]
    direction TB
    SP["System Prompt = SOP 规则 + 槽位草稿"] --> M["qwen-plus 推理"]
    M -->|"tool_calls"| EX["工具执行器<br/>Zod 校验（验证 V2）"]
    EX -->|"role:tool 观察结果 / 错误"| M
    M -->|"无 tool_calls"| END1["结束"]
  end

  LLM -->|"异常/超时"| FB["规则降级 runFallback"]

  subgraph MEM["记忆系统"]
    WM["工作记忆 ctx.slots"]
    STM["短期记忆 最近16条 Message"]
    EVT["事件记忆 role=event"]
    LTM["长期记忆 Booking/User/Shop 表"]
  end

  EX <--> WM
  SP --- WM
  SP --- STM
  EX -->|"getMyBookings 等"| LTM

  EX -->|"prepareBooking"| PROP["签名提案卡<br/>（验证 V3/V4）"]
  PROP --> USER["用户点击确认 + 短信验证码<br/>（HITL 验证 V5）"]
  USER --> COMMIT["确定性接口 createBooking<br/>（验证 V6/V7）"]
  COMMIT --> WF["状态机 runWorkflowTransition<br/>（验证 V8）"]
  WF --> EVT
  DET --> SAVE["持久化 slots + 回复"]
  END1 --> SAVE
  FB --> SAVE
  SAVE --> WM
  SAVE --> STM
```

---

## 三、规划（Planning）是怎么做的

本项目**没有独立的 Planner 模块**，而是采用 **「SOP 内嵌 + 状态驱动的槽位填充规划（Slot-Filling Planning）」**：

1. **规划知识写在 System Prompt 里**（[prompt.ts L21-L27](../src/scenes/haircut/prompt.ts#L21-L27)）：
   “先 `updateBookingDraft` 记录 → 缺什么问什么、一次一项 → 缺时间先 `checkAvailability` → 齐全后 `prepareBooking`”。这相当于一份固定的任务分解树。
2. **规划状态外置在 `slots` 里**：每轮把当前草稿 JSON 注入 Prompt（[prompt.ts L20](../src/scenes/haircut/prompt.ts#L20)），模型不必“记住”计划进行到哪一步。
3. **工具返回“下一步提示”**：`updateBookingDraft` 返回 `missing: ["time", ...]`（[tools.ts L130-L131](../src/scenes/haircut/tools.ts#L130-L131)），`prepareBooking` 失败时返回 “15:00 已约满，附近可约：…”。**工具结果直接驱动模型的下一步决策**，这就是 ReAct 中的 Observe → Re-plan。
4. **跨轮规划由用户交互推进**：缺字段时模型不会无限循环，而是调用 `suggestReplies` / `checkAvailability` 生成选项，把“下一步”交给用户点选，随后走 0 Token 的确定性通道。

```mermaid
stateDiagram-v2
  [*] --> 收集草稿: 用户说出任意信息
  收集草稿 --> 收集草稿: updateBookingDraft 返回 missing 非空<br/>追问一项 / suggestReplies
  收集草稿 --> 查询余量: 缺 time
  查询余量 --> 收集草稿: checkAvailability 给出可约时段
  收集草稿 --> 生成提案: missing 为空
  生成提案 --> 收集草稿: prepareBooking 返回 error<br/>（已约满→附近时段）
  生成提案 --> 等待人工确认: 签名确认卡下发
  等待人工确认 --> [*]: AI 退场，交给确定性接口
```

> **与主流对比**：Plan-and-Execute 会先产出完整计划再逐步执行；本项目任务短（3–5 步）、路径固定，用 SOP + 槽位就够，**避免了规划器的额外 Token 与漂移风险**，这是正确取舍。

---

## 四、多次工具调用是怎么执行的

| 机制 | 实现 | 位置 |
|---|---|---|
| 单轮多工具（并行 tool_calls） | 模型可一次返回多个 tool_call，按 `index` 拼接流式分片，**逐个串行执行** | [runner.ts L82-L87, L95-L107](../src/core/agent/runner.ts#L82-L107) |
| 多轮链式调用 | `for round < 4`：工具结果以 `role:tool` 回填后再次请求模型，直到不再调用工具 | [runner.ts L71-L108](../src/core/agent/runner.ts#L71-L108) |
| 视图与推理分离 | 工具返回 `{result, cards, suggestions}`：`cards` 直接流式推前端，模型只看精简 `result` | [`Out.apply`](../src/core/agent/runner.ts#L22-L28) |
| 错误自纠 | 未知工具 / Zod 失败 / 业务错误 → `{error}` 回填给模型，让模型改参数或改为追问 | [runner.ts L103-L106](../src/core/agent/runner.ts#L103-L106)、[`formatToolError`](../src/core/agent/tool.ts#L86-L91) |
| 共享工作记忆 | 所有工具共享同一个 `ctx`，对 `ctx.slots` 的修改对后续工具立即可见 | [tools.ts L128](../src/scenes/haircut/tools.ts#L128) |

典型一句话完成预约（“明天下午3点两个人”）的调用链：

```mermaid
sequenceDiagram
  participant M as qwen-plus
  participant X as 工具执行器
  participant S as ctx.slots（工作记忆）
  participant F as 前端
  Note over M,X: 第 1 轮
  M->>X: updateBookingDraft(date, time="15:00", people=2)
  X->>S: Zod 校验 + checkDate + maxPeople → 写入
  X-->>M: {draft, missing: []}
  Note over M,X: 第 2 轮
  M->>X: prepareBooking()
  X->>S: 读取草稿 → 营业时间/空闲时段复核 → 签 HMAC
  X-->>F: booking_confirm 卡片（直推，不经模型）
  X-->>M: {ok, note:"已展示确认卡"}
  Note over M,X: 第 3 轮
  M-->>F: "帮您安排好啦，核对后点确认～"（≤60字）
```

---

## 五、记忆系统（四层）

| 层级 | 认知科学对应（CoALA） | 本项目实现 | 写入方 | 读取方式 |
|---|---|---|---|---|
| **工作记忆** | Working Memory | `ctx.slots`（styleId/date/time/people/remark），落库 `Conversation.slots` | 工具、确定性动作 | 每轮注入 System Prompt |
| **短期情景记忆** | Episodic（近期） | 最近 **16 条** `Message`；卡片经 [`formatHaircutCardNote`](../src/scenes/haircut/cards.ts#L136-L152) 压缩为 `[展示确认卡：…]` | 对话管线 | 拼入 messages 历史 |
| **事件记忆** | 环境反馈 | `role:"event"` 消息（提交、确认、拒绝、超时、完成） | 业务代码 [`appendEventForUser`](../src/core/conversation.ts#L44-L47) | 作为历史进入下一轮上下文 |
| **长期记忆** | Semantic / Procedural | 门店信息（注入 Prompt）、`Booking`/`User` 表（工具按需检索）、SOP（Prompt 规则 = 程序性记忆） | 业务数据 | `getMyBookings`、`getShopInfo` 等工具 |

```mermaid
flowchart LR
  subgraph Turn["单轮执行"]
    P["System Prompt"] --> LLM["LLM"]
    H["历史16条"] --> LLM
    LLM <--> T["工具"]
    T <--> WM["ctx.slots"]
  end
  DBS[("Conversation.slots")] -->|"loadContext"| WM
  WM -->|"saveSlots"| DBS
  WM -->|"注入草稿"| P
  MSG[("Message 表<br/>user / assistant / event")] -->|"最近16条 + 卡片摘要"| H
  BIZ["业务接口 / 状态机 / Cron"] -->|"appendEventForUser"| MSG
  T -->|"按需查询"| LT[("Booking / Shop / User")]
```

**协同要点**：工作记忆保证“计划进度”不依赖模型记性；事件记忆让“AI 视角”与“真实业务状态”同步（商家拒绝后，下一轮 AI 一定能看到）；长期记忆不灌进上下文，而是**通过工具检索**，节省 Token。

---

## 六、验证系统（八层，纵深防御）

| 层 | 阶段 | 校验内容 | 位置 |
|---|---|---|---|
| V1 | 输入 | Zod 信封（≤300 字）、`actionSchema`、限流、内容安全 | [chat.ts L12-L36](../src/core/agent/chat.ts#L12-L36) |
| V2 | 工具参数 | 剥离 `null` → Zod 强校验（HH:mm、人数 1–10）→ 错误回填自纠 | [tool.ts L59-L63](../src/core/agent/tool.ts#L59-L63) |
| V3 | 工具业务预检 | 日期合法、款式属于本店、人数上限 | [tools.ts L120-L127](../src/scenes/haircut/tools.ts#L120-L127) |
| V4 | 提案生成 | 字段齐全、营业时间、真实空闲时段、附近可约推荐；价格由服务端计算后 **HMAC 签名（10 分钟）** | [booking.ts L41-L69](../src/scenes/haircut/domain/booking.ts#L41-L69) |
| V5 | 人机确认 | 用户核对确认卡并点击；首次需短信验证码 | 前端确认卡 + `bindVerifiedPhone` |
| V6 | 提交前 | 幂等键、验签且 `uid` 一致、时间未过、在途预约上限、服务/款式跨店校验 | [booking.ts L104-L135](../src/scenes/haircut/domain/booking.ts#L104-L135) |
| V7 | 落库 | 事务内找空闲理发师 + **PostgreSQL GiST 排他约束**防超卖 | [booking.ts L139-L180](../src/scenes/haircut/domain/booking.ts#L139-L180) |
| V8 | 状态流转 | 执行者权限 → `FOR UPDATE` 行锁 → 起始状态合法 → 业务守卫 → 事务内副作用 | [workflow.ts L47-L62](../src/core/workflow.ts#L47-L62) |

```mermaid
flowchart LR
  V1["V1 输入守卫"] --> V2["V2 工具参数 Zod"] --> V3["V3 工具业务预检"] --> V4["V4 提案复核 + 签名"]
  V4 ==>|"AI 边界"| V5["V5 人工确认 + 验证码"]
  V5 --> V6["V6 验签/幂等/跨店"] --> V7["V7 事务 + GiST 约束"] --> V8["V8 状态机守卫"]
  V2 -. "失败回填 → 模型自纠" .-> V2
  V4 -. "约满 → 附近时段 → 重新规划" .-> V3
  style V5 fill:#0f766e,color:#fff
```

**核心思想**：V1–V4 是“软验证”（失败结果回给模型，形成 ReAct 自纠闭环）；V5–V8 是“硬验证”（失败直接拒绝，不依赖模型）。**模型越界的最坏结果只是“生成一张错误的确认卡”，永远无法直接产生错误订单。**

---

## 七、规划 × 工具 × 记忆 × 验证 如何协同完成一次任务

```mermaid
sequenceDiagram
  autonumber
  participant U as 用户
  participant G as 入口守卫 V1
  participant MEM as 记忆（slots/历史/事件）
  participant L as LLM（SOP 规划）
  participant T as 工具 + V2/V3
  participant P as 提案 V4
  participant B as 确定性接口 V6-V8
  U->>G: “明天下午3点两个人”
  G->>MEM: 读取 slots + 最近16条（含 event）
  MEM->>L: Prompt（规则 + 草稿）+ 历史
  L->>T: updateBookingDraft（规划第1步）
  T->>MEM: 写工作记忆
  T-->>L: missing=[]（观察 → 重新规划）
  L->>P: prepareBooking（规划第2步）
  P->>P: 复核余量 + 签名
  P-->>U: 确认卡
  L-->>U: 简短口语回复
  MEM->>MEM: 保存 slots + 回复（短期记忆）
  U->>B: 点击确认（HITL）
  B->>B: 验签 → 事务 → 约束 → 状态机
  B->>MEM: appendEventForUser（事件记忆）
  Note over MEM,L: 下一轮 LLM 自动“看到”预约已提交/已确认
```

---

## 八、与主流单体 Agent 架构的逐项对比（不含 RAG、多 Agent）

| 主流组件 / 模式 | 业界典型实现 | 本项目 | 评价 |
|---|---|---|---|
| **Augmented LLM**（LLM + 工具 + 记忆） | LangChain Agent、OpenAI Assistants | 自研最小运行时（~350 行） | ✅ 依赖少、可控 |
| **ReAct 循环** | Thought/Action/Observation 文本协议 | 原生 Function Calling + 有界 4 轮 | ✅ 有界、可降级 |
| **Routing** | 分类器 / LLM 路由 | action/text 硬路由 + 拦截器 | ✅ 60–75% 流量 0 Token |
| **Prompt Chaining** | 固定多步 Prompt | 由 SOP 规则 + 工具 `missing` 隐式串联 | ✅ |
| **Plan-and-Execute** | 规划器生成步骤列表 → 执行器 | 无；SOP + 槽位替代 | ✅ 短流程无需；⚠️ 多场景复杂任务时再考虑 |
| **Parallelization** | 并发执行独立工具 | 支持多 tool_calls，但**串行执行** | ⚠️ 可改 `Promise.all`（只读工具安全） |
| **Evaluator-Optimizer / Reflexion** | 生成 → 评审 → 重写 | 无独立评审；靠工具错误回填自纠 | ⚠️ 缺输出侧校验（LLM 文字中的价格/时间未核对） |
| **Human-in-the-Loop** | 中断等待审批（LangGraph interrupt） | 签名提案卡 + 用户点击 + 验证码 | ✅ 优于多数框架实现 |
| **工作记忆** | Scratchpad / State | `slots` 结构化状态，注入 Prompt | ✅ |
| **短期记忆** | 滑动窗口 / 摘要缓冲 | 16 条滑动窗口 + 卡片摘要 | ⚠️ 未持久化 tool 调用轨迹；无摘要压缩 |
| **长期记忆** | 向量库 / 用户画像（MemGPT） | 业务表 + 工具检索 | ✅ 当前足够（RAG 不在范围） |
| **Guardrails** | NeMo Guardrails、Llama Guard | Zod + 限流 + `moderateText`（仅长度） | ⚠️ 内容安全待接入阿里云 |
| **确定性执行层** | 通常缺失，由 Agent 直接写库 | 状态机 + 事务 + DB 约束 + Outbox Job | ✅ 本项目最大亮点 |
| **降级 / 容错** | 重试 | 超时 → 规则引擎全功能降级 | ✅ |
| **可观测性** | LangSmith / Langfuse Trace | 仅 `console.error` | ❌ 无 Token / 工具轨迹记录 |

```mermaid
flowchart TB
  subgraph Mainstream["主流单体 Agent 参考架构"]
    direction TB
    MP["Profile/Persona"] --> MPL["Planner（显式）"]
    MPL --> MA["Action：Tools（可读写）"]
    MA --> MO["Observation"]
    MO --> MR["Reflection/Critic"]
    MR --> MPL
    MM["Memory：短期 + 长期向量"] <--> MPL
    MG["Guardrails（输入/输出）"]
  end
  subgraph Ours["本项目"]
    direction TB
    OP["Scene Prompt（店铺人设 + SOP）"] --> OPL["隐式规划：SOP + slots.missing"]
    OPL --> OA["Action：read / propose 工具"]
    OA --> OO["Observation：result / error 回填"]
    OO --> OPL
    OM["Memory：slots + 16条窗口 + event + 业务表"] <--> OPL
    OA --> OH["HITL 提案确认"]
    OH --> OD["确定性执行层：状态机 + 事务 + 约束"]
    OD --> OM
    OG["Guardrails：Zod + 限流 + 签名（输出侧缺）"]
  end
```

---

## 九、核验中发现的差距（按优先级）

1. **第 4 轮末尾无收尾回复**：若第 4 轮仍返回 tool_calls，工具会执行但模型没有机会总结（[runner.ts L71-L109](../src/core/agent/runner.ts#L71-L109)）。建议最后一轮传 `tool_choice: "none"` 强制出文字。
2. **工具轨迹未进入记忆**：本轮 `tool_calls / role:tool` 消息不入库，跨轮只剩卡片摘要。建议把精简轨迹写入 `Message.meta`，同时作为可观测数据。
3. **缺输出侧验证**：模型文字中出现的价格/时间未与工具结果核对，仅靠 Prompt 约束。可加轻量正则核对（价格数字必须出现在本轮 `result` 中）。
4. **只读工具串行执行**：可对 `kind === "read"` 的工具 `Promise.all` 并发。
5. **流式中途降级会拼接半截文字**、**缺 `max_tokens` / `temperature` / usage 统计**（与 [AGENT_SCALING_BLUEPRINT.md](./AGENT_SCALING_BLUEPRINT.md) 2.3 节一致）。

> **总评**：这是一个**“窄而深”的生产级单体 Agent**——在规划上用 SOP + 状态替代规划器，在行动上用 read/propose 收窄权限，在记忆上用结构化槽位 + 事件回写替代向量库，在验证上用 8 层纵深防御把 AI 与业务结果彻底隔离。对当前单场景、短流程的预约业务，这比引入 Plan-and-Execute、Reflexion 或多 Agent 更合适；下一步的重点是**可观测性与输出侧验证**，而不是更复杂的推理架构。

---

## 十、Agentic 应用工程质量多维评分

评分基准 0–10 分，对比三个参照：**典型 Demo**（LangChain 快速原型）、**典型生产框架应用**、**业界标杆**（Anthropic、LangGraph 生产实践）。分数基于上述源码核验与 [AGENT_SCALING_BLUEPRINT.md](./AGENT_SCALING_BLUEPRINT.md)，属于主观判断，非行业认证标准分。

| # | 维度 | 本项目 | 典型 Demo | 典型生产框架应用 | 标杆 | 说明 |
|---|---|---|---|---|---|---|
| 1 | 安全与权限边界 | **9.5** | 3 | 6 | 9.5 | 工具类型只有 `read` / `propose`，代码层禁止写库；提案令牌签名且 10 分钟有效，另有人工确认与验证码。最坏情况是生成一张错误确认卡，无法直接产生订单。 |
| 2 | 执行层可靠性（事务、幂等、并发） | **9.5** | 2 | 6 | 9 | 数据库排他约束防超卖、行锁状态机、幂等键、事务内任务表与失败重试。 |
| 3 | 验证与护栏纵深 | **8.5** | 2 | 5 | 9 | 八层验证。扣分：模型回复文字中的价格/时间未核对；内容安全仅检查长度。 |
| 4 | 架构分层与可扩展性 | **9.0** | 3 | 6 | 9 | `core` / `scenes` 解耦并由 ESLint 强制，场景插件契约统一。扣分：页面外壳与部分路由仍是理发场景专用。 |
| 5 | 规划与工具编排 | **7.5** | 4 | 7 | 9 | 以提示词步骤 + 草稿字段替代规划器，适合当前短流程。扣分：只读工具串行；最后一轮工具调用后无收尾回复；无输出侧自检。 |
| 6 | 记忆设计 | **7.5** | 3 | 6 | 8.5 | 工作记忆、对话窗口、事件回写、业务表四层分工清晰。扣分：无历史摘要压缩；工具轨迹未保存；对话未按店铺隔离。 |
| 7 | 容错与降级 | **8.5** | 2 | 5 | 8.5 | 确定性通道不依赖大模型，超时/报错切规则引擎仍可完成预约。扣分：流式中途出错时降级会拼接半截文字。 |
| 8 | 成本与性能治理 | **4.5** | 2 | 5 | 8.5 | 60%–75% 高频操作走零 Token 通道。缺 Token 统计、`max_tokens`、大小模型分级、额度熔断。 |
| 9 | 可观测性与审计 | **3.5** | 1 | 6.5 | 9 | 仅有 `BookingEvent`、`NotifyLog`、`console.error`，看不到 AI 的工具调用、费用与耗时。 |
| 10 | 评测与质量保障 | **4.0** | 1 | 5 | 8.5 | 有单测与 26 项端到端冒烟，但只跑规则引擎；无大模型路径评测集，无回归门禁。 |
| 11 | 多租户与规模化就绪 | **5.0** | 1 | 5 | 8.5 | 表结构与鉴权已具备；3 处写死取第一家店、对话未按店隔离、限流为进程内、轮询无节制。 |
| 12 | 工程基础（类型、部署、文档） | **8.5** | 4 | 6.5 | 8.5 | 全程 TypeScript + Zod，构建、ESLint、两套部署环境与文档齐全。 |

### 汇总

| 汇总项 | 分数 |
|---|---|
| **简单平均** | **7.1** |
| **加权综合**（安全、执行层、验证 ×1.5；可观测、评测、成本 ×1.2） | **约 7.0** |
| 典型 Demo | 约 2.4 |
| 典型生产框架应用 | 约 5.8 |
| 业界标杆 | 约 8.8 |

```mermaid
xychart-beta
  title "各维度得分（本项目）"
  x-axis ["安全","执行层","验证","分层","规划","记忆","容错","成本","可观测","评测","多租户","基础"]
  y-axis "分数" 0 --> 10
  bar [9.5,9.5,8.5,9,7.5,7.5,8.5,4.5,3.5,4,5,8.5]
```

### 评分结论

- **强项在业务安全与执行可靠性**：安全、执行层、验证、分层、容错、工程基础均在 8.5 分以上，接近标杆。
- **弱项在运营侧**：可观测性、评测、成本、多租户均在 5 分以下，距标杆差 3–5 分，是综合分被拉到 7.0 左右的原因。
- **综合水平**：明显高于典型生产框架应用（5.8），比标杆低约 1.8 分；差距几乎全部来自“怎么看见、怎么算账、怎么自动测质量”，而非“怎么不出事”。
- **优先补课顺序**：
  1. 可观测性：新增 `AgentTrace` 表，记录 Token、工具调用与耗时。
  2. 成本控制：加 `max_tokens`、用量统计与额度熔断。
  3. 评测集：约 50 条用例覆盖大模型路径，接入 CI。
  4. 多租户改造。

  完成前两步，综合分预计可升至约 7.8。
