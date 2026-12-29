# 银滩理发预约（yintan-barber）：Agent 协同机制解读、单 Agent 成熟度评估与 1→10→100 规模化蓝图

> **基于当前仓库真实代码审阅编写**（含提交 `66ae611` 已修复的跨店鉴权与提案绑定逻辑）。
> **对齐的架构前提**：1–2 人精简团队、1→10 坚持纯 Next.js + PostgreSQL 单体栈、单店码直达优先（10→100 再叠加平台聚合找店）、大模型费用平台兜底并通过技术手段极致降本、采用 PG 极简双表实现 AI 追踪与业务审计。

---

## 一、项目中 Agent 的协同工作全景（图示化精讲）

这套项目的核心哲学不是「让大模型接管一切」，而是 **「AI 负责自然语言理解与提议，确定性代码负责业务校验与落库，对话流作为统一的交互与状态总线」**。

### 1.1 系统三层协同架构

```mermaid
flowchart TB
  subgraph Client["前端交互层（H5 / 微信内）"]
    UI["ChatApp 对话流与卡片渲染"]
    GAL["Gallery 拦截路由图库"]
    MP["MerchantPanel 商家操作面板"]
  end

  subgraph Entry["统一入口与网关（Next.js Route Handlers）"]
    API_CHAT["POST /api/chat（NDJSON 流式）"]
    API_BIZ["POST /api/bookings 与 /action（确定性交易）"]
    API_CRON["GET /api/cron/tick（定时任务驱动）"]
  end

  subgraph CoreAgent["通用 Agent 管线（src/core/agent）"]
    GUARD["限流 + 内容安全 + 动作校验"]
    DET["确定性通道 runSceneAction（0 Token）"]
    INTERCEPT["前置拦截 interceptText（如评价追问）"]
    LLM_LOOP["LLM 工具循环 runSceneLLM（最多 4 轮 / 20s 超时）"]
    FALLBACK["规则降级引擎 runFallback（中文日期时间解析）"]
  end

  subgraph HaircutScene["理发场景插件（src/scenes/haircut）"]
    PROMPT["无状态 Prompt（注入时间 / 门店 / slots 草稿）"]
    TOOLS["7 个安全受限工具（仅 read 与 propose，无 write）"]
    WF["haircutWorkflow 状态机 + 事务副作用"]
    PROPOSAL["HS256 提案令牌（10 分钟有效）"]
  end

  subgraph Infra["数据与外部能力"]
    PG[("PostgreSQL（Conversation / Booking / Job / GiST 排他约束）")]
    LLM_API["阿里云百炼 qwen-plus（OpenAI 兼容接口）"]
    NOTIFY["通知适配器（微信模板消息 / 短信 / 企微）"]
  end

  UI -->|"按钮 / 卡片点击 action"| API_CHAT
  UI -->|"自由文本 text"| API_CHAT
  GAL -->|"选款带回"| UI
  UI -->|"点确认预约（带签名 token）"| API_BIZ
  MP -->|"店家确认 / 拒绝 / 完成"| API_BIZ

  API_CHAT --> GUARD
  GUARD -->|"有 action"| DET
  GUARD -->|"有 text"| INTERCEPT
  INTERCEPT -->|"未拦截且 LLM_MODE=dashscope"| LLM_LOOP
  INTERCEPT -->|"mock 或 LLM 异常降级"| FALLBACK

  DET --> TOOLS
  FALLBACK --> TOOLS
  LLM_LOOP <--> LLM_API
  LLM_LOOP --> PROMPT
  LLM_LOOP --> TOOLS

  TOOLS -->|"prepareBooking"| PROPOSAL
  PROPOSAL -.->|"确认卡下发到前端"| UI
  API_BIZ -->|"验签 + 事务 + 行锁"| WF
  WF -->|"状态变更 + Outbox Job + 回写事件消息"| PG
  API_CRON --> PG
  PG --> NOTIFY
```

**关键源码映射**：
- 对话入口与流式封装：[chat/route.ts](../src/app/api/chat/route.ts)、[`handleChatTurn`](../src/core/agent/chat.ts#L19-L74)
- 双通道调度与工具循环：[`runSceneAction`](../src/core/agent/runner.ts#L36-L45)、[`runSceneLLM`](../src/core/agent/runner.ts#L48-L111)、[`runSceneText`](../src/core/agent/runner.ts#L114-L140)
- 工具安全边界：[`defineTool`](../src/core/agent/tool.ts#L39-L65)（`ToolKind` 严格限定为 `"read" | "propose"`）
- 场景插件契约与理发实现：[`Scene`](../src/core/scene.ts#L24-L57)、[`haircutScene`](../src/scenes/haircut/index.ts#L19-L52)

---

### 1.2 一次完整预约的端到端协作时序

下面展示用户说「明天下午3点两个人剪发」到「店家确认预约」的完整协同过程，重点观察 **AI 在哪里结束、确定性代码在哪里接管**：

```mermaid
sequenceDiagram
  autonumber
  actor U as 顾客（H5）
  participant Chat as "/api/chat + handleChatTurn"
  participant Runner as "runSceneLLM（runner.ts）"
  participant LLM as "百炼 qwen-plus"
  participant Tools as "haircut/tools.ts"
  participant Biz as "/api/bookings（确定性接口）"
  participant DB as "PostgreSQL + Job"
  actor M as 理发店老板

  U->>Chat: 发送文本「明天下午3点两个人剪发」
  Chat->>DB: 写入 user Message，加载 Conversation.slots 与门店
  Chat->>Runner: 进入大模型通道（读最近 16 条消息）
  Runner->>LLM: SystemPrompt（含当前时间/草稿）+ 历史 + 7 个 Tool Schema
  LLM-->>Runner: tool_call: updateBookingDraft(date, time, people)
  Runner->>Tools: Zod 校验并更新内存 ctx.slots
  Tools-->>Runner: result: { draft, missing: [] }
  Runner->>LLM: 回传工具结果（第 2 轮循环）
  LLM-->>Runner: tool_call: prepareBooking()
  Runner->>Tools: 校验营业时间与空闲时段，签发 HS256 提案 Token
  Tools-->>Runner: result(文本摘要) + card(booking_confirm 含 token)
  Runner-->>U: NDJSON 流推送确认卡片（此时数据库无预约记录）
  Runner->>LLM: 回传结果（第 3 轮循环）
  LLM-->>Runner: 流式输出简短口语回复（<=60字）
  Runner-->>U: NDJSON 流推送文字 + done
  Chat->>DB: 落库 ctx.slots 与 assistant Message

  Note over U,Biz: --- 安全分界线：AI 彻底退场，下面 100% 为确定性交易 ---

  U->>Biz: 点击【确认预约】POST /api/bookings（token + idempotencyKey + 验证码）
  Biz->>Biz: 验签 token（只信令牌内 shopId/price/time，不信前端）
  Biz->>DB: 事务：绑手机 -> 找空闲理发师 -> INSERT Booking（GiST 防超卖）-> 写 BookingEvent 与 4 条 Job
  Biz->>DB: appendEventForUser 往对话追加「待确认」事件卡片
  Biz-->>U: 返回预约凭证卡 + 触发 after() 立即发送通知
  DB-->>M: 微信模板消息 / 短信 / 企微通知

  M->>Biz: 打开商家链接点击【确认】POST /api/bookings/:id/action
  Biz->>DB: 校验 booking.shopId 归属 -> 行锁 FOR UPDATE -> 状态改 CONFIRMED -> 写提醒 Job
  Biz->>DB: appendEventForUser 往顾客对话追加「店家已确认」事件
  Note over U,DB: 顾客页轮询拉取新事件；下次跟 AI 聊天时，AI 自动在历史中看到最新确认状态
```

---

### 1.3 Agent 单轮内部执行与「三重兜底」流转

```mermaid
flowchart TD
  IN["收到请求：text 或 action"] --> RL["rateLimit：20次/分钟/用户"]
  RL --> TYPE{"输入类型？"}

  TYPE -->|"结构化 action（点快捷按钮/选发型/点时段）"| ACT["runSceneAction（确定性代码）"]
  ACT --> SAVE["保存 slots + assistant Message + emit done"]

  TYPE -->|"自由文本 text"| MOD["moderateText 内容安全检查"]
  MOD --> INT{"interceptText 拦截？（如评价打星后追问）"}
  INT -->|"true：直接写入评价感受"| SAVE
  INT -->|"false"| MODE{"LLM_MODE=dashscope 且有 API Key？"}

  MODE -->|"否（mock 模式）"| FB["runHaircutFallback（正则日期/时间/人数解析）"]
  MODE -->|"是"| LOOP["runSceneLLM（for round 0..3）"]

  LOOP -->|"正常完成（无更多 tool_calls）"| EMPTY{"有文字或卡片？"}
  EMPTY -->|"是"| SAVE
  EMPTY -->|"否"| SAY_EMPTY["兜底话术 emptyReplyText"] --> SAVE

  LOOP -->|"超时 20s / 限流 / 接口报错"| WARN["emit 提示：AI 繁忙已切换快捷模式"] --> FB
  FB --> SAVE
```

### 1.4 这套协同机制最值得称道的 5 个工程设计

1. **结构级权限隔离（而非 Prompt 祈祷）**：[`ToolKind`](../src/core/agent/tool.ts#L8) 只有 `"read"` 和 `"propose"`，在代码类型与启动校验（[`defineScene`](../src/core/scene.ts#L62-L71)）层就彻底禁用了写库工具。哪怕遭遇 Prompt Injection，大模型也物理上无法直接改库或下单。
2. **「视图」与「推理」分离**：每个工具返回 `{ result, cards, suggestions }`。富媒体卡片（图片、价格、时间网格、签名 Token）通过 [`Out.apply`](../src/core/agent/runner.ts#L22-L28) 直接流式推给前端，而大模型只收到极简 JSON 摘要（`result`）。既防止模型篡改价格/地址，又大幅节省上下文 Token。
3. **单一 Schema 事实来源 + 模型脏数据清洗**：[`defineTool`](../src/core/agent/tool.ts#L39-L65) 用 Zod v4 直接导出 JSON Schema 给 LLM，执行前先经 [`stripNullishFields`](../src/core/agent/tool.ts#L29-L34) 剥离兼容模型常输出的 `null`，再做 Zod 强校验，校验错误经 [`formatToolError`](../src/core/agent/tool.ts#L86-L91) 返还给模型自纠。
4. **双通道天然降本与高可用**：大约 60%–75% 的预约高频动作（选发型、点 `slot_picker` 时段、查门店、查我的预约）全部走 `action` 确定性通道，**零大模型费用、毫秒级响应**；大模型挂了也能靠 [`runHaircutFallback`](../src/scenes/haircut/fallback.ts#L177-L246) 继续完成预约。
5. **对话即状态总线（Event Sourcing 轻实现）**：业务侧任何状态流转（提交、确认、拒绝、超时、完成）都会通过 [`appendEventForUser`](../src/core/conversation.ts#L44-L47) 写回 `Message` 表（`role: "event"`），下一轮 `runSceneLLM` 经 [`formatCardForLLM`](../src/scenes/haircut/index.ts#L29) 读入上下文，天然避免「AI 以为还没确认、其实商家已拒绝」的状态撕裂。

---

## 二、单 Agent 架构成熟度评估与深度评价

### 2.1 在单 Agent 工程阶梯中的定位

业界衡量垂直业务场景的单 Agent 应用，通常可分为 **L1–L5** 五个成熟度台阶：

| 级别 | 名称 | 核心特征 | 本项目现状 |
|---|---|---|---|
| **L1** | Prompt 套壳 | 单轮/多轮聊天，无工具、无状态、纯文字 | 已超越 |
| **L2** | Tool-Using 原型 | 接入 Function Calling 与简单数据库查询，但易幻觉、无事务安全与降级 | 已超越 |
| **L3** | **生产安全型任务 Agent** | **严格读写边界、人机确认（HITL）、确定性状态机、幂等与并发约束、降级通道、插件化分层** | **当前主力所在（业务安全达 L4，工程治理偏 L2，综合 L3.2）** |
| **L4** | 可观测 & 可控成本 Agent | 全链路 Token/工具/耗时追踪、大小模型路由、多租户配额熔断、自动化评测集（Eval）门禁 | **核心短板（1→10 / 10→100 必补）** |
| **L5** | 自适应运营级 Agent | 线上 Badcase 自动回流评测、A/B Prompt 灰度、多租户自助知识/规则编排与异常自愈 | 100+ 规模后演进方向 |

> **一句话总评**：在**「单 Agent 怎么做才不闯祸」**这件事上，你们的代码已经达到 **一线生产水准（Top 15% 的实战质量）**——甚至好过很多盲目堆 LangChain / Multi-Agent 框架的项目；但在**「单 Agent 怎么算账、怎么排查、怎么不靠人肉测质量、怎么服务多家店」**的工程运营维度，还停留在 **单店 MVP 阶段（L2）**。

### 2.2 分维度雷达评分（基于最新代码核验）

| 评估维度 | 当前评分 | 关键证据与评价 |
|---|---|---|
| **安全边界与人机确认（HITL）** | **9.5 / 10** | `read/propose` 工具边界 + HS256 签名提案令牌 + 服务端只信令牌；`66ae611` 已修复跨店鉴权（[merchant.ts](../src/scenes/haircut/domain/merchant.ts#L42-L67)）与提案门店强校验（[booking.ts](../src/scenes/haircut/domain/booking.ts#L121-L135)） |
| **事务一致性与并发防超卖** | **9.5 / 10** | PostgreSQL GiST 排他约束 `booking_no_overlap` + 状态机 `FOR UPDATE` 行锁 + `idempotencyKey` + 事务内 Outbox `Job`（`SKIP LOCKED`） |
| **交互效率与容错降级** | **8.5 / 10** | 双通道分流 + 卡片直推前端 + 规则降级引擎；唯一瑕疵是流式中途报错降级会拼接半截文字 |
| **代码分层与场景扩展性** | **9.0 / 10** | `src/core` 与 `src/scenes` 彻底解耦，并用 ESLint `no-restricted-imports` 强制守护边界 |
| **多商家上下文就绪度** | **5.0 / 10** | 表结构与鉴权已就绪，但 3 处 [`getShop()`](../src/scenes/haircut/domain/shop.ts#L5-L9) 仍写死取第一家店，且 `Conversation` 未按店铺隔离 |
| **成本治理与 Token 管控** | **3.0 / 10** | 靠双通道省了不少钱，但缺少 Token 统计、无 `max_tokens` 限制、无大小模型分级、无单店/单人额度熔断 |
| **可观测性与审计日志** | **3.5 / 10** | 仅有 `BookingEvent` / `NotifyLog` / `console.error`；完全看不到 AI 每次调了什么工具、花了几分钱、商家改了什么配置 |
| **AI 质量评测与合规** | **3.0 / 10** | `smoke.mjs` 只跑 mock 规则引擎；[`moderateText`](../src/core/adapters/moderation.ts#L3-L6) 仅校验长度未接内容安全 |

### 2.3 当前代码中值得立刻修掉的 6 个具体技术细节

1. **流式中途报错降级产生“拼接乱码”**：[`runSceneText`](../src/core/agent/runner.ts#L130-L139) 中，若 `runSceneLLM` 已经吐出 10 个字后网络中断，`catch` 里会直接追加 `"（AI 繁忙，已切换为快捷模式）"` 并运行 `runFallback`，且新建的 `out` 与此前已发出的流式块不一致。**修复**：新增 `{ t: "reset" }` NDJSON 事件，降级前先通知前端清空本轮半截气泡，再走 `runFallback`。
2. **LLM 请求缺少基础护栏参数**：[`runner.ts:72`](../src/core/agent/runner.ts#L72) 调用 `client.chat.completions.create` 时未传 `stream_options: { include_usage: true }`（拿不到真实 Token 消耗）、未传 `max_tokens: 300`（防止模型抽风吐千字长文烧钱）、未传 `temperature: 0.3`（预约类工具调用需要低随机性以提升稳定度）。
3. **3 处残余单店写死 + 对话串店隐患**：目前仅剩 3 处仍在调用 [`getShop()`](../src/scenes/haircut/domain/shop.ts#L5-L9)（`api/session/route.ts`、`api/styles/route.ts`、`scenes/haircut/tools.ts`），同时 `Conversation` 唯一键是 `(userId, sceneId)`。第二家店接入后，用户从 A 店切到 B 店会把 A 店的 `styleId` 草稿带过去。
4. **进程内限流无淘汰机制且跨实例失效**：[`rateLimit`](../src/core/http.ts#L38-L44) 的 `buckets` Map 只增不删，且在 Vercel Serverless 多实例下每个实例各自计数。
5. **单轮多工具串行执行且无单工具超时**：[`runner.ts:95-107`](../src/core/agent/runner.ts#L95-L107) 用 `for...of` 逐个执行 `calls`，无单工具耗时统计与超时保护。
6. **高频率无差别轮询**：[`ChatApp.tsx:17`](../src/components/chat/ChatApp.tsx#L17) 只要页面可见每 15 秒轮询一次 `/api/chat/history`，即使该用户没有任何进行中的预约。100 家店并发在线时会造成大量无效 DB 读。

---

## 三、商家规模演进总览：1 → 10 与 10 → 100

```mermaid
flowchart LR
  subgraph S0["当前（1 家店 MVP）"]
    A1["单店写死 getShop()"]
    A2["单一模型 qwen-plus"]
    A3["console 日志 + BookingEvent"]
    A4["seed.ts 录入店铺数据"]
  end

  subgraph S1["阶段一：1 → 10 家店（纯 Next.js + PG 单体）"]
    B1["入口参数 ?s=shopId + 对话按店隔离"]
    B2["四层降本：规则快路径 + 大小模型分级 + PG 额度熔断"]
    B3["PG 双表：AgentTrace + AuditLog + 定时清理"]
    B4["极简平台管理页 + 人工协助入驻 + PG 跨实例限流"]
  end

  subgraph S2["阶段二：10 → 100 家店（平台聚合 + 自助运营）"]
    C1["平台总入口 + searchShops 选店路由 + 距离/评分排序"]
    C2["商家自助后台 + OSS 图片直传 + 内容安全审核流"]
    C3["轻量 Redis（限流/配额/会话缓存）+ 轮询改按需/SSE"]
    C4["CI 评测集（50条用例）+ 商家响应率/成本看板 + 隐私号"]
  end

  S0 -->|"约 2 周（1-2人）"| S1
  S1 -->|"按商家增长分批上线"| S2
```

### 各维度演进对照矩阵

| 维度 | 当前（1 店） | 1 → 10 家店（重点：稳、省、可查） | 10 → 100 家店（重点：自助、发现、防刷） |
|---|---|---|---|
| **顾客入口与路由** | 固定取第一家店 | **单店二维码/链接直达** `/?s=<shopId>`；微信带参二维码 `shop_<id>` | 保留单店码 + **平台总入口**，新增 `searchShops` 工具与「附近门店选择卡」 |
| **对话与槽位隔离** | `(userId, sceneId)` | 改为 `(userId, sceneId, shopId)`（`shopId` 可空表示平台态） | 平台态选店后锁定 `shopId` 进入单店对话；支持一键「换一家店」 |
| **商家成员与权限** | `Shop.ownerUserId` 单店主 | 新增 `ShopMember(shopId, userId, role)` 支持店长 + 店员 + 一人多店 | 叠加平台 `Admin` 角色、入驻审核状态（`PENDING/ACTIVE/SUSPENDED`） |
| **大模型成本控制** | 全走 `qwen-plus`，无统计 | **四层降本**：规则快路径 + Prompt 缓存结构 + `turbo/plus` 双档 + PG 日额度熔断 | 单店 AI 成本月报、异常刷量自动封禁、可选把 AI 额度打包进商家 SaaS 套餐 |
| **审计与可观测** | `BookingEvent` + `NotifyLog` | **PG 双表**：`AgentTrace`（AI 账本与工具轨迹）+ `AuditLog`（敏感操作） | 定时汇总表（按店日维度指标）、超时/降级率/费用异常企微告警 |
| **商家配置与入驻** | 手改 `seed.ts` | 1 个受密码/角色保护的极简内部管理页 `/admin`（CRUD 门店/服务/发型/理发师） | 商家自助工作台（调营业时间、临时休假、传发型图自动过内容安全） |
| **性能与基础设施** | 进程内限流 + 15s 轮询 | 限流改 PG 轻量表；仅在有 `PENDING/CONFIRMED` 预约时轮询；`cron/tick` 循环清队列 | 引入轻量 Redis（阿里云/Upstash）扛高频限流与热点店铺缓存；表按 90/180 天归档清理 |

---

## 四、重点专题一：大模型 API 成本治理（专业且简单有效）

### 4.1 算一笔明白账：1 / 10 / 100 家店每月烧多少钱？

先建立合理的业务量模型（基于社区理发店真实频次估算）：
- 假设**单店日均 20 个预约订单**，加上只看不约的咨询流量，**单店日均约 40 个活跃对话会话**。
- 得益于你们已做的「双通道」，大部分用户靠点卡片完成预约；平均每个会话产生 **2.5 轮自由文本**进入 AI，其中约 40% 会触发 2 轮工具调用循环（即每轮文本平均消耗约 **1.4 次 LLM API 请求**）。
- **单店每日 LLM 请求数** = `40 × 2.5 × 1.4 = 140 次/天`（每月约 **4,200 次**）。
- **未优化单次请求 Token**：System Prompt (~300) + 7 个 Tool Schema (~900) + 16 条历史 (~1,200) = **输入 ~2,400 tokens**，**输出 ~180 tokens**。

以阿里云百炼参考阶梯价估算（`qwen-plus` 约 ¥0.8 / 百万输入、¥2.0 / 百万输出；`qwen-turbo`/`qwen-flash` 约 ¥0.15 / 百万输入、¥0.6 / 百万输出；命中前缀缓存输入再打约 2–4 折）：

| 规模 | 月度总请求（估算） | 方案 A：现状直跑 `qwen-plus`（无优化） | 方案 B：四层降本后（快路径+瘦身+双档+缓存） | 降幅与评价 |
|---|---|---|---|---|
| **1 家店** | ~4,200 次 | 约 ¥9.6 / 月 | **约 ¥1.5–2.2 / 月** | 几乎忽略不计，但要防恶意刷接口 |
| **10 家店** | ~42,000 次 | 约 ¥96 / 月 | **约 ¥15–22 / 月** | 10 家店每月不到一杯咖啡钱 |
| **100 家店** | ~420,000 次 | 约 ¥960 / 月 | **约 ¥150–220 / 月** | **正常流量很便宜；真正让你破产的不是正常客户，而是刷子、死循环和超长上下文** |

> **核心洞察**：正常预约业务的 LLM 账单其实非常可控（100 店优化后仅约 ¥200/月），**真正的成本风险点有 3 个**：
> 1. 恶意用户/爬虫疯狂发长文本刷 `/api/chat`（目前进程内限流在 Serverless 下形同虚设）；
> 2. 历史消息越带越长 + 无 `max_tokens` + 模型反复调错工具跑满 4 轮；
> 3. 100 家店后如果每家店塞进几十条长文案知识库到 System Prompt，单次输入会暴涨 5–10 倍。

---

### 4.2 四层极简降本方案（纯代码 + PG，零额外组件）

#### 第 1 层：确定性前置快路径（把 30%–40% 简单文本变成 0 Token）
在 [`runSceneText`](../src/core/agent/runner.ts#L114-L140) 调用 LLM 之前，复用你已有的 `interceptText` 或加一个极轻的 `tryFastPath`：
- 精准命中极高频、无歧义短语时直接走确定性工具，**0 Token 响应**：
  - 查门店/营业时间/地址/电话（如 `/^(地址|在哪|电话|营业时间|几点关门|门店信息)$/`）→ 直接调 `getShopInfoTool`
  - 查我的预约（如 `/^(我的预约|查预约|预约记录)$/`）→ 直接调 `getMyBookingsTool`
  - 纯快捷选项回复（如用户直接打字 `"今天"`、`"明天"`、`"1人"`、`"2人"` 且草稿正好缺这一项）→ 直接填槽 + `askNext()`
- **原则**：只拦截**高置信度短语**，长句子或带复合意图的全部放行给 LLM，绝不为了省几厘钱伤害智能体验。

#### 第 2 层：上下文瘦身 + 顺手吃满 Prompt Cache（省 50% 输入 Token）
只需调整 3 处细节（改动量 < 20 行）：
1. **静态前缀置顶，动态变量放末尾**：现在 [`buildHaircutSystemPrompt`](../src/scenes/haircut/prompt.ts#L15-L29) 第一行就放了每分钟都在变的 `nowContext()`，导致百炼的隐式前缀缓存（Context Cache）**每次都会失效**！
   - **改法**：把固定规则 + 门店静态信息放在 System Prompt 最前面；把 `现在时间` 和 `当前预约草稿 slots` 放到最后一行（甚至追加到最后一条 user 消息前），静态前缀（规则 + 7 个 Tool Schema ≈ 1,100 tokens）即可稳定命中缓存！
2. **历史窗口从 16 条缩到 8 条**：预约草稿已经完整结构化保存在 `ctx.slots` 里，根本不需要带 16 条远古对话。取最近 **8 条**，且单条历史超过 150 字做截断，足够覆盖当前预约上下文。
3. **强制护栏参数**：在 `runner.ts` 中固定加上 `max_tokens: 260`、`temperature: 0.25`、`stream_options: { include_usage: true }`。

#### 第 3 层：大小模型双档路由（省 60% 单价）
无需复杂分类器，用一条 10 行的启发式规则即可分流：

```ts
// src/core/agent/model-router.ts（示例骨架）
export function selectModel(input: { text: string; slots: Record<string, unknown>; hasActiveTools?: boolean }) {
  const e = env();
  const len = input.text.length;
  // 场景 A：短句、单意图补槽（如 "改到明天下午4点"、"两个人"、"男士短发"）→ 走低价高速小模型
  const isSimpleTurn = len <= 24 && !/(但是|不过|顺便|还要|推荐.*适合|怎么.*比较|能不能.*同时)/.test(input.text);
  if (isSimpleTurn) {
    return { model: e.LLM_MODEL_FAST || "qwen-turbo", tier: "fast" as const };
  }
  // 场景 B：长描述、多约束、咨询建议 → 走主力模型
  return { model: e.LLM_MODEL || "qwen-plus", tier: "main" as const };
}
```
> 若小模型调用工具连续报错 2 次，可在同一轮自动升级到 `LLM_MODEL` 重试一次，兼顾省钱与准确率。

#### 第 4 层：单用户 + 单店铺额度熔断（防刷死保底，静默降级不丢单）
用 PostgreSQL 一张极简原子计数表实现**跨 Serverless 实例有效**的防刷与预算锁，**不需要 Redis**：

```prisma
/// 通用日级/分钟级限流与 AI 配额计数（纯 PG，支持 Serverless 多实例）
model QuotaCounter {
  /// 复合键，例如：
  /// - "rl:chat:<userId>:<yyyyMMddHHmm>"   每分钟对话限流
  /// - "ai:user:<userId>:<yyyyMMdd>"       单用户每日 LLM 轮次上限（如 30 轮）
  /// - "ai:shop:<shopId>:<yyyyMMdd>"       单店铺每日 LLM 轮次上限（如 500 轮）
  key       String   @id
  count     Int      @default(0)
  expiresAt DateTime @db.Timestamptz(3)

  @@index([expiresAt])
}
```

**原子递增只需一条原生 SQL（毫秒级、无并发竞争）**：

```ts
export async function bumpQuota(key: string, limit: number, ttlSec: number): Promise<{ allowed: boolean; count: number }> {
  const expiresAt = new Date(Date.now() + ttlSec * 1000);
  const rows = await db.$queryRaw<{ count: number }[]>`
    INSERT INTO "QuotaCounter" ("key", "count", "expiresAt")
    VALUES (${key}, 1, ${expiresAt})
    ON CONFLICT ("key") DO UPDATE
      SET "count" = CASE WHEN "QuotaCounter"."expiresAt" < now() THEN 1 ELSE "QuotaCounter"."count" + 1 END,
          "expiresAt" = CASE WHEN "QuotaCounter"."expiresAt" < now() THEN ${expiresAt} ELSE "QuotaCounter"."expiresAt" END
    RETURNING "count"
  `;
  const count = rows[0]?.count ?? 1;
  return { allowed: count <= limit, count };
}
```

**熔断体验设计（关键！）**：
- **触发单用户分钟限流**（> 15 次/分）：返回 429 防刷。
- **触发单用户或单店每日 AI 配额**（如单用户 > 30 轮/天，单店 > 500 轮/天）：**不要报错赶走顾客！** 直接跳过 `runSceneLLM`，静默降级到 `runFallback`（并在 `AgentTrace` 记下 `fallbackReason: "quota_exceeded"`），同时给平台发一条低频企微告警。顾客依然能顺畅完成预约，平台成本绝对封顶。

---

## 五、重点专题二：PG 极简双表审计与可观测性设计

为了满足「1–2 人团队零运维负担，但查问题、算账、防越权样样能打」，将现有表与新增双表做清晰职责切分：

```mermaid
erDiagram
  Conversation ||--o{ Message : "记录用户可见气泡与卡片"
  Conversation ||--o{ AgentTrace : "记录每轮AI执行与成本"
  Shop ||--o{ AgentTrace : "按店核算Token与降级率"
  Shop ||--o{ Booking : "承载业务订单"
  Booking ||--o{ BookingEvent : "订单状态变更历史"
  Shop ||--o{ AuditLog : "记录商家与管理员敏感操作"
  User ||--o{ AuditLog : "记录操作者身份"
```

### 5.1 表 1：`AgentTrace`（AI 运行轨迹 + 成本账本）

专门回答 4 个高频问题：**花了多少钱？慢在哪一环？AI 为什么这么回复？为什么降级了？**

```prisma
model AgentTrace {
  id               String   @id @default(cuid())
  requestId        String   @unique // 关联单次 /api/chat 请求
  sceneId          String
  shopId           String?  // 多商家按店归账核心维度
  userId           String
  conversationId   String
  /// action(确定性) | fast_path(规则快路径) | llm(大模型) | fallback(降级)
  channel          String
  model            String?  // 例如 qwen-turbo / qwen-plus
  promptTokens     Int      @default(0)
  cachedTokens     Int      @default(0) // 命中的前缀缓存 token，便于验证缓存收益
  completionTokens Int      @default(0)
  /// 预估费用（单位：微元 = 10^-6 元，整数存储无浮点误差，如 1200 表示 ¥0.0012）
  costMicroCny     Int      @default(0)
  toolRounds       Int      @default(0)
  /// 精简工具调用链：[{ name, ms, ok, argsSummary, err? }]（注意脱敏，不存手机号明文）
  toolCalls        Json     @default("[]")
  ttftMs           Int?     // 首字延迟（Time To First Token）
  totalMs          Int      // 本轮总耗时
  ok               Boolean  @default(true)
  fallbackReason   String?  // timeout | api_error | quota_exceeded | mock_mode
  errorMessage     String?
  createdAt        DateTime @default(now()) @db.Timestamptz(3)

  @@index([shopId, createdAt])
  @@index([channel, createdAt])
  @@index([createdAt])
}
```

**零侵入落地方式（不增加用户等待时间）**：
1. 在 [`runner.ts:72`](../src/core/agent/runner.ts#L72) 加上 `stream_options: { include_usage: true }`，从最后一个 chunk 读取 `chunk.usage`（含 `prompt_tokens`、`completion_tokens`、`prompt_tokens_details?.cached_tokens`）。
2. 在 `handleChatTurn` 的 `finally` 块或 Next.js `after()` 中异步写入 `AgentTrace`（即使写日志失败也仅 `console.error`，绝不影响主对话流）。

---

### 5.2 表 2：`AuditLog`（商家、管理员与安全敏感操作审计）

专门回答 3 个风控问题：**谁改了价格或配置？谁看了客户完整手机号？谁试图越权操作别家店？**

```prisma
model AuditLog {
  id         String   @id @default(cuid())
  shopId     String?  // 涉及的店铺（平台级操作为空）
  actorId    String?  // 操作者 userId（系统任务为 "system"）
  actorRole  String   // user | merchant | admin | system | anonymous
  /// 统一动词命名：<域>.<动作>，如：
  /// shop.update_hours / service.update_price / style.publish /
  /// booking.view_phone / booking.merchant_action /
  /// auth.cross_shop_denied / merchant.bind_owner
  action     String
  targetType String   // shop | service | style | booking | member
  targetId   String
  result     String   // allow | deny | error
  /// 变更前后精简快照：{ before?, after?, reason? }（严禁存密码/完整验证码）
  diff       Json?
  ip         String?
  userAgent  String?
  createdAt  DateTime @default(now()) @db.Timestamptz(3)

  @@index([shopId, createdAt])
  @@index([actorId, createdAt])
  @@index([action, createdAt])
  @@index([createdAt])
}
```

**1→10 阶段必须埋点的 6 类高危事件（仅需调用一个统一的 `recordAudit()` 辅助函数）**：

| 审计事件 `action` | 触发点 | 价值 |
|---|---|---|
| `auth.cross_shop_denied` | `merchantAccess` 返回 `ok: false` 且请求带 `bookingId` | 第一时间发现跨店越权试探或链接泄露 |
| `merchant.bind_owner` | `/api/merchant/bind` 绑定或更换店主 | 防止店铺控制权被异常抢占 |
| `booking.view_phone` | 商家在面板点击「查看完整手机号」 | 客诉隐私溯源（面板默认打码，仅对 `CONFIRMED` 预约按需明文展开并记审计） |
| `service.update_price` / `shop.update_hours` | 管理页修改服务价格、营业时间、理发师 | 解决「顾客说预约时价格不对」的扯皮纠纷 |
| `moderation.rejected` | 用户消息或商家上传文案/图片触发内容安全拦截 | 合规留证 + 识别恶意账号 |
| `admin.override_booking` | 平台管理员人工取消/补偿订单 | 防止内部误操作无据可查 |

---

### 5.3 开箱即用的运营 SQL 与自动清理策略

不需要立刻搭建 BI 看板，初期用 3 条固定 SQL（或放进 `/admin` 一个简单表格页）就能看清全局：

```sql
-- 1. 过去 30 天各门店 AI 成本、调用量与降级率排行
SELECT "shopId",
       COUNT(*) AS turns,
       SUM(CASE WHEN channel = 'llm' THEN 1 ELSE 0 END) AS llm_turns,
       ROUND(SUM("costMicroCny") / 1000000.0, 4) AS cost_cny,
       ROUND(AVG("totalMs")) AS avg_ms,
       SUM(CASE WHEN channel = 'fallback' THEN 1 ELSE 0 END) AS fallbacks
FROM "AgentTrace"
WHERE "createdAt" >= now() - interval '30 days'
GROUP BY "shopId"
ORDER BY cost_cny DESC;

-- 2. 近 24 小时越权拦截与异常失败告警
SELECT "action", "shopId", "actorId", "targetId", "ip", "createdAt"
FROM "AuditLog"
WHERE "result" = 'deny' AND "createdAt" >= now() - interval '24 hours'
ORDER BY "createdAt" DESC;
```

**零运维表清理（复用现有 `Job` 调度机制）**：
- 新增一个每日凌晨 03:30 执行的系统任务 `core.retention_cleanup`：
  - `QuotaCounter`：删除 `expiresAt < now() - interval '1 day'`
  - `Job`（`DONE`/`CANCELLED`）：保留 **30 天**
  - `NotifyLog` / `SmsCode`：保留 **90 天**
  - `AgentTrace`：明细保留 **90 天**（清理前可选把按天按店的汇总写入一张极小的 `DailyShopMetric` 长期留存）
  - `Message` / `AuditLog`：保留 **180 天**（与隐私政策对齐）

---

## 六、分阶段可执行落地路线图

### 阶段一：1 → 10 家店（纯 Next.js + PG 单体栈，建议 2 周完成）

目标：**彻底解除单店硬编码，补齐防刷、算账与可查能力，能稳稳跑起 10 家理发店。**

| 优先级 | 任务项 | 核心动作 | 验收标准 |
|---|---|---|---|
| **P0** | **1. 多店上下文贯通** | 移除剩余 3 处 `getShop()` 硬编码；入口支持 `/?s=<shopId>`（微信带参二维码 `shop_<id>`）；`Conversation` 唯一键升级为 `(userId, sceneId, shopId)` | 同一用户分别扫 A 店和 B 店二维码，看到各自发型/营业时间，草稿互不串店 |
| **P0** | **2. 多成员权限模型** | 新增 `ShopMember(shopId, userId, openid, phone, role)` 替代单值 `ownerUserId`；更新 `merchantAccess` 查成员表 | 支持一店多理发师/店长接单，也支持一人管理多家分店；补齐跨店 403 单测 |
| **P0** | **3. 跨实例限流 + 配额熔断** | 新增 `QuotaCounter` 表与 `bumpQuota()`；替换进程内 `rateLimit`；接入单用户/单店每日 AI 熔断静默降级 | 多实例并发下短信与对话限流生效；超额后自动无感切规则模式完成预约 |
| **P1** | **4. 接入 `AgentTrace` 与 `AuditLog`** | 开启 `include_usage: true`、`max_tokens: 260`、`temperature: 0.25`；修复流式降级 `reset` 事件；写入双表并埋点 6 类审计事件 | 每轮对话能查到精确 Token、成本（微元）、工具链耗时；跨店拦截与查手机号留痕 |
| **P1** | **5. 四层降本落地** | 调整 System Prompt 把静态规则置顶吃缓存；历史窗口缩至 8 条；上线 `tryFastPath` + `qwen-turbo/qwen-plus` 双档路由 | 单次预约平均 LLM 成本下降 60% 以上，首字延迟显著降低 |
| **P1** | **6. 极简内部管理页 `/admin`** | 仅平台管理员可登录，提供门店、理发师、服务项目、发型图链接的增删改查 + 1 页汇总看板（跑上面 SQL） | 新签第 2–10 家店时，运营 10 分钟内通过页面配完上线，不再碰 `seed.ts` |
| **P2** | **7. 运维止血 3 件套** | ① 对话页仅在有进行中预约时 15s 轮询（无预约时 60s 或仅切回前台刷新）；② `/api/cron/tick` 改为批循环直至队列清空；③ 上线 `retention_cleanup` 与真实阿里云内容安全/短信 | 闲置页面 DB QPS 降低 80%；数据表不会无限膨胀；合规上线就绪 |

---

### 阶段二：10 → 100 家店（平台聚合 + 商家自助 + 工程护城河）

目标：**减少人工入驻瓶颈、开放平台选店流量、建立 AI 质量回归门禁。**

| 模块 | 触发时机（何时才做，不提前过度设计） | 具体落地方案 |
|---|---|---|
| **平台总入口与跨店选店 Agent** | 门店数 ≥ 10 且有平台公域流量时 | 1. 入口不带 `s` 时进入「选店态」（`shopId = null`）；<br>2. 新增只读工具 `searchShops(lat, lng, keyword, sort)` 与「门店列表卡」（复用已有 `Shop.lat/lng`）；<br>3. 选店后通过确定性动作 `pick_shop` 锁定 `shopId`，无缝切入现有单店预约体验。 |
| **商家自助台 + 内容安全审核流** | 门店数 ≥ 15，人工维护菜单/休假忙不过来时 | 1. 开放商家自助编辑营业时间、临时休假（新增 `ShopClosure` 与 `StylistSchedule`）、上传发型图直传阿里云 OSS；<br>2. 商家提交的文案/图片统一先过阿里云内容安全审核再置为 `active`，全程记入 `AuditLog`。 |
| **AI 评测集（Eval）门禁** | 首次修改 Prompt、调整双档路由或换模型前 | 在 `scripts/eval-llm.ts` 沉淀 **30–50 条真实脱敏对话用例**（覆盖模糊时间、改期、防编造价格、Prompt 注入、多意图），每次改动跑一遍，校验工具命中率 ≥ 95%、零编造价格。 |
| **基础设施平滑升级** | 同时在线 > 300 人或单分 QPS > 50 时 | 1. 把 `QuotaCounter` 高频限流和热点 `Shop/Style` 读缓存迁到轻量 **Redis（Upstash / 阿里云 Redis）**；<br>2. 订单状态推送从轮询升级为按需 **SSE**；<br>3. 客户隐私进一步收紧：默认仅展示脱敏号，必要时接阿里云隐私保护通话（虚拟号）。 |
| **商家绩效与平台治理** | 门店数 ≥ 30 时 | 基于 `BookingEvent` 和 `AgentTrace` 每日定时产出 `DailyShopMetric`：统计每店**确认率、平均响应时长、超时过期率、好评率、单店 AI 成本**。超时率过高的店铺自动降权或暂停接单。 |

---

## 七、给 1–2 人团队的 3 条落地避坑提醒

> [!IMPORTANT]
> 1. **不要过早升级成 Multi-Agent**：即便到 100 家店，理发预约依然是高确定性的任务型工作流。「选店态 + 单店态」本质只是**同一套单 Agent 运行时按上下文切换不同的工具子集**（未选店暴露 `searchShops`，选定后暴露单店 7 个工具），复杂度远低于多 Agent 编排，延迟和费用只有其 1/3。
> 2. **先把 `AuditLog` 和 `AgentTrace` 建起来，再上第 2 家店**：成本和优化永远靠数据说话。有了一周的 `AgentTrace` 真实数据，你一眼就能看出哪条规则最值得做成快路径、哪个提示词导致模型老调错工具。
> 3. **把「降级可成交」当成铁律**：无论未来接入限流、额度熔断还是内容安全，只要不是恶意攻击，异常时都应该优雅退回 `runHaircutFallback` + `slot_picker` 卡片，确保**大模型哪怕完全宕机，100 家店依然一单不丢**。
