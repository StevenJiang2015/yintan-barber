# 乳山银滩 AI 服务平台 · 理发预约 MVP

服务号菜单打开的 H5 对话页面，完整流程如下：

**对话看发型 → 预约 → 店家确认 → 双向通知 → 服务完成 → 评价**

- AI 只负责理解用户和发起交互；预约等业务由确定性代码处理。
- 支持富媒体卡片。
- 只有 2 个页面：对话页 `/`，以及图库页 `/gallery`（以全屏层方式打开）。商家确认在对话页的商家模式中完成。

- 架构与设计说明：[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- Agentic 应用技术评估与脚手架最佳实践：[docs/AGENTIC_PLAYBOOK.md](docs/AGENTIC_PLAYBOOK.md)
- 平台底座评估（新增场景 × 商家规模化）：[docs/PLATFORM_ASSESSMENT.md](docs/PLATFORM_ASSESSMENT.md)
- Agent 架构核验与工程质量评分：[docs/AGENT_ARCHITECTURE_ASSESSMENT.md](docs/AGENT_ARCHITECTURE_ASSESSMENT.md)
- 原始方案：[docs/barber_booking_tech_plan_v2.md](docs/barber_booking_tech_plan_v2.md)

## 演示视频

- **产品体验演示（9:16 竖屏）**：[docs/ai_booking_promo_9x16.mp4](docs/ai_booking_promo_9x16.mp4) — 展示手机端 H5 对话选发型、预约确认与完整服务流程。
- **Agentic 架构讲解（16:9 横屏）**：[docs/agentic_architecture_16x9.mp4](docs/agentic_architecture_16x9.mp4) — 介绍系统三层协同架构、AI 权限边界与确定性业务流转设计。

## 技术栈

- **应用框架**：Next.js 16（App Router）、React 19、TypeScript、Tailwind CSS 4
- **数据库**：Prisma 7 + PostgreSQL
  - 本地使用内置 PostgreSQL
  - 演示环境使用 Neon
  - 生产环境使用阿里云 RDS
- **大模型**：阿里云百炼 `qwen-plus`，通过 OpenAI 兼容接口调用；没有 API Key 时可使用内置规则引擎
- **部署**：
  - 演示环境：Vercel Hobby + cron-job.org
  - 生产环境：阿里云 ECS + Docker Compose

## Agent 架构核验与工程质量评分

基于当前代码对单体 Agent 的架构归类（路由门控 + 有界 ReAct + Propose–Commit 人机确认）、规划与多次工具调用、四层记忆系统、八层验证纵深，以及与主流单体 Agent 架构的逐项对比和 12 维度工程质量评分（加权综合约 **7.0 / 10**，业务安全与执行层可靠性 9.5 / 10），详见完整报告：

- [docs/AGENT_ARCHITECTURE_ASSESSMENT.md](docs/AGENT_ARCHITECTURE_ASSESSMENT.md)

## 代码结构

### 目录结构

```
src/
├── core/                             【核心】与业务场景无关，可原样复用到租房、保洁、维修等场景
│   ├── scene.ts                      场景插件契约 Scene + defineScene（校验 id、工具名、工具类型）
│   ├── workflow.ts                   通用状态机引擎 runWorkflowTransition（权限 → 行锁 → 状态校验 → 守卫 → 持久化 → 副作用）
│   ├── jobs.ts                       任务队列：enqueue / cancelJobs / processDueJobs(handlers) / buildJobHandlers
│   ├── conversation.ts               对话与消息（按 用户 + 场景 隔离）、事件消息
│   ├── cards.ts                      通用卡片 CommonCard（notice）与泛型 ChatMessage / StreamEvent
│   ├── tokens.ts                     通用 HMAC 业务令牌 signToken(purpose, payload) / verifyToken
│   ├── phone.ts                      手机号验证码发送、校验、绑定、打码
│   ├── session.ts  http.ts  env.ts  db.ts  time.ts  images.ts
│   ├── agent/
│   │   ├── chat.ts                   通用对话管线 handleChatTurn（限流 · 内容安全 · 动作校验 · 流式 · 入库）
│   │   ├── runner.ts                 确定性通道 / 大模型工具循环 / 降级规则引擎
│   │   ├── tool.ts                   defineTool：单一 Zod 定义 → 服务端校验 + 自动导出 JSON Schema
│   │   └── parse.ts                  中文日期/时间/人数解析（场景规则通过参数传入）
│   └── adapters/                     wechat.ts、sms.ts、notifier.ts、moderation.ts
├── scenes/                           【场景】每个业务一个目录
│   ├── index.ts                      服务端注册表：withScene / resolveSceneId / jobHandlers / runDueJobs
│   ├── cards.ts                      前端用的卡片联合类型（客户端安全）
│   ├── ui.ts                         前端卡片渲染器注册表
│   └── haircut/                      理发预约场景
│       ├── index.ts                  组装 haircutScene（工具、提示词、动作、任务处理器……）
│       ├── cards.ts                  场景 id、卡片、动作 schema、对话槽位（客户端安全）
│       ├── prompt.ts  tools.ts  fallback.ts
│       ├── workflow.ts               状态转换规则、守卫、事务副作用、通知文案
│       ├── domain/                   业务实现：booking（提案·创建·状态流转）、availability、notify、handlers、
│       │                             jobs（任务名与入队封装）、tokens（提案/商家/绑定令牌）、shop、merchant、view
│       └── ui/                       场景卡片组件与渲染器映射（CardView.tsx）
├── components/                       页面外壳与通用 UI：chat/（对话页）、cards/（NoticeCard、CardView、类型）、gallery/、merchant/
├── app/                              页面与 Route Handlers（只做“胶水”：鉴权、取参数、调用核心或场景）
│   ├── page.tsx  gallery/page.tsx  @overlay/(.)gallery/page.tsx
│   └── api/  session · chat · chat/history · styles · sms/send · bookings/* · merchant/* · cron/tick
│             demo/fastforward · auth/wx/* · wechat · placeholder · health
├── proxy.ts                          微信内首次访问 → 网页授权
└── generated/prisma/                 Prisma Client（生成，不入库）
prisma/   schema.prisma（分【核心】与【场景】两段）、migrations/、seed.ts
scripts/  db-local.mjs、cron-local.mjs、merchant-link.ts、scene.test.ts、smoke.mjs
deploy/   nginx/default.conf
Dockerfile  docker-compose.yml  vercel.json
```

### 分层与依赖规则（ESLint 强制）

```
app/ ──► scenes/ ──► core/
  │         ▲          ▲
  └──► components/ ────┘
```

| 规则 | 说明 | 如何保证 |
|---|---|---|
| `core` 不能依赖 `scenes`、`components`、`app` | 核心只通过接口（`Scene`、`WorkflowSpec`、任务处理器表）被场景“注入”，不认识任何具体业务 | `eslint.config.mjs` 中的 `no-restricted-imports`，违反即 `npm run lint` 报错 |
| 场景之间不能互相引用内部实现 | 例如保洁场景不能 `import "@/scenes/haircut/domain/..."`，共用能力应下沉到 `core` | ESLint 按 `src/scenes/*` 目录自动为每个场景生成规则，新增场景无需改配置 |
| `scenes/<x>/cards.ts` 必须客户端安全 | 前端会引用它（卡片类型、动作 schema），不能引入数据库或 Node 模块 | 约定 + 构建时报错 |
| 任务类型名带场景前缀 | 存库为 `"<sceneId>.<name>"`（如 `haircut.notify`），注册时自动加前缀并检查重名 | `buildJobHandlers` |
| 对话按场景隔离 | `Conversation` 唯一键为 `(userId, sceneId)`；`/api/chat` 与 `/api/chat/history` 接受 `scene` 参数（缺省为默认场景），未知场景返回 400 | 数据库唯一约束 + `resolveSceneId` |

新增业务场景的步骤见 [docs/ARCHITECTURE.md 第 3.3 节](docs/ARCHITECTURE.md)。

## 项目中 Agent 的协同工作全景（图示化精讲）

这套项目的核心哲学不是「让大模型接管一切」，而是 **「AI 负责自然语言理解与提议，确定性代码负责业务校验与落库，对话流作为统一的交互与状态总线」**。

### 系统三层协同架构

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
- 对话入口与流式封装：[chat/route.ts](src/app/api/chat/route.ts)、[`handleChatTurn`](src/core/agent/chat.ts#L19-L74)
- 双通道调度与工具循环：[`runSceneAction`](src/core/agent/runner.ts#L36-L45)、[`runSceneLLM`](src/core/agent/runner.ts#L48-L111)、[`runSceneText`](src/core/agent/runner.ts#L114-L140)
- 工具安全边界：[`defineTool`](src/core/agent/tool.ts#L39-L65)（`ToolKind` 严格限定为 `"read" | "propose"`）
- 场景插件契约与理发实现：[`Scene`](src/core/scene.ts#L24-L57)、[`haircutScene`](src/scenes/haircut/index.ts#L19-L52)

### 一次完整预约的端到端协作时序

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

### Agent 单轮内部执行与「三重兜底」流转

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

### 这套协同机制最值得称道的 5 个工程设计

1. **结构级权限隔离（而非 Prompt 祈祷）**：[`ToolKind`](src/core/agent/tool.ts#L8) 只有 `"read"` 和 `"propose"`，在代码类型与启动校验（[`defineScene`](src/core/scene.ts#L62-L71)）层就彻底禁用了写库工具。哪怕遭遇 Prompt Injection，大模型也物理上无法直接改库或下单。
2. **「视图」与「推理」分离**：每个工具返回 `{ result, cards, suggestions }`。富媒体卡片（图片、价格、时间网格、签名 Token）通过 [`Out.apply`](src/core/agent/runner.ts#L22-L28) 直接流式推给前端，而大模型只收到极简 JSON 摘要（`result`）。既防止模型篡改价格/地址，又大幅节省上下文 Token。
3. **单一 Schema 事实来源 + 模型脏数据清洗**：[`defineTool`](src/core/agent/tool.ts#L39-L65) 用 Zod v4 直接导出 JSON Schema 给 LLM，执行前先经 [`stripNullishFields`](src/core/agent/tool.ts#L29-L34) 剥离兼容模型常输出的 `null`，再做 Zod 强校验，校验错误经 [`formatToolError`](src/core/agent/tool.ts#L86-L91) 返还给模型自纠。
4. **双通道天然降本与高可用**：大约 60%–75% 的预约高频动作（选发型、点 `slot_picker` 时段、查门店、查我的预约）全部走 `action` 确定性通道，**零大模型费用、毫秒级响应**；大模型挂了也能靠 [`runHaircutFallback`](src/scenes/haircut/fallback.ts#L177-L246) 继续完成预约。
5. **对话即状态总线（Event Sourcing 轻实现）**：业务侧任何状态流转（提交、确认、拒绝、超时、完成）都会通过 [`appendEventForUser`](src/core/conversation.ts#L44-L47) 写回 `Message` 表（`role: "event"`），下一轮 `runSceneLLM` 经 [`formatCardForLLM`](src/scenes/haircut/index.ts#L29) 读入上下文，天然避免「AI 以为还没确认、其实商家已拒绝」的状态撕裂。

## 单 Agent 架构成熟度评估与深度评价

### 在单 Agent 工程阶梯中的定位

业界衡量垂直业务场景的单 Agent 应用，通常可分为 **L1–L5** 五个成熟度台阶：

| 级别 | 名称 | 核心特征 | 本项目现状 |
|---|---|---|---|
| **L1** | Prompt 套壳 | 单轮/多轮聊天，无工具、无状态、纯文字 | 已超越 |
| **L2** | Tool-Using 原型 | 接入 Function Calling 与简单数据库查询，但易幻觉、无事务安全与降级 | 已超越 |
| **L3** | **生产安全型任务 Agent** | **严格读写边界、人机确认（HITL）、确定性状态机、幂等与并发约束、降级通道、插件化分层** | **当前主力所在（业务安全达 L4，工程治理偏 L2，综合 L3.2）** |
| **L4** | 可观测 & 可控成本 Agent | 全链路 Token/工具/耗时追踪、大小模型路由、多租户配额熔断、自动化评测集（Eval）门禁 | **核心短板（1→10 / 10→100 必补）** |
| **L5** | 自适应运营级 Agent | 线上 Badcase 自动回流评测、A/B Prompt 灰度、多租户自助知识/规则编排与异常自愈 | 100+ 规模后演进方向 |

> **一句话总评**：在**「单 Agent 怎么做才不闯祸」**这件事上，你们的代码已经达到 **一线生产水准（Top 15% 的实战质量）**——甚至好过很多盲目堆 LangChain / Multi-Agent 框架的项目；但在**「单 Agent 怎么算账、怎么排查、怎么不靠人肉测质量、怎么服务多家店」**的工程运营维度，还停留在 **单店 MVP 阶段（L2）**。

### 分维度雷达评分（基于最新代码核验）

| 评估维度 | 当前评分 | 关键证据与评价 |
|---|---|---|
| **安全边界与人机确认（HITL）** | **9.5 / 10** | `read/propose` 工具边界 + HS256 签名提案令牌 + 服务端只信令牌；`66ae611` 已修复跨店鉴权（[merchant.ts](src/scenes/haircut/domain/merchant.ts#L42-L67)）与提案门店强校验（[booking.ts](src/scenes/haircut/domain/booking.ts#L121-L135)） |
| **事务一致性与并发防超卖** | **9.5 / 10** | PostgreSQL GiST 排他约束 `booking_no_overlap` + 状态机 `FOR UPDATE` 行锁 + `idempotencyKey` + 事务内 Outbox `Job`（`SKIP LOCKED`） |
| **交互效率与容错降级** | **8.5 / 10** | 双通道分流 + 卡片直推前端 + 规则降级引擎；唯一瑕疵是流式中途报错降级会拼接半截文字 |
| **代码分层与场景扩展性** | **9.0 / 10** | `src/core` 与 `src/scenes` 彻底解耦，并用 ESLint `no-restricted-imports` 强制守护边界 |
| **多商家上下文就绪度** | **5.0 / 10** | 表结构与鉴权已就绪，但 3 处 [`getShop()`](src/scenes/haircut/domain/shop.ts#L5-L9) 仍写死取第一家店，且 `Conversation` 未按店铺隔离 |
| **成本治理与 Token 管控** | **3.0 / 10** | 靠双通道省了不少钱，但缺少 Token 统计、无 `max_tokens` 限制、无大小模型分级、无单店/单人额度熔断 |
| **可观测性与审计日志** | **3.5 / 10** | 仅有 `BookingEvent` / `NotifyLog` / `console.error`；完全看不到 AI 每次调了什么工具、花了几分钱、商家改了什么配置 |
| **AI 质量评测与合规** | **3.0 / 10** | `smoke.mjs` 只跑 mock 规则引擎；[`moderateText`](src/core/adapters/moderation.ts#L3-L6) 仅校验长度未接内容安全 |

完整评估细节与 1→10→100 规模化演进方案见 [docs/AGENT_SCALING_BLUEPRINT.md](docs/AGENT_SCALING_BLUEPRINT.md)。

## 本地快速开始

需要 Node.js 20.19 或更高版本。不需要 Docker 或 Homebrew。

```bash
npm install
cp .env.example .env              # 默认：规则引擎 + 短信 mock + 不接微信 + 演示模式

# 终端 1：启动本地 PostgreSQL 17（数据保存在 .local-pg/）
npm run db:local

# 终端 2：首次运行时初始化数据库，然后启动应用
npx prisma migrate deploy && npm run db:seed
npm run dev                       # 打开 http://localhost:3000（用浏览器手机模式查看）

# 可选，终端 3：每分钟触发一次定时任务（超时、提醒、自动完成）
npm run cron:local
```

> 如果 `npm install` 报错 `EACCES`，原因是 `~/.npm` 缓存目录中有属于 root 的文件。可以执行 `sudo chown -R $(id -u):$(id -g) ~/.npm` 修复，或临时使用 `npm_config_cache=/tmp/npm-cache npm install`。

## 验证清单

| 步骤 | 操作 |
|---|---|
| 1. 用户流程 | 打开 `/`。直接在首页轮播卡点选一款发型（可随时点【暂停】或【全部(21)】），随后在弹出的【选择到店时间】卡片中点选理发师、人数、日期和时段并点【确认时间】，确认卡即出现。手机号可随便填，验证码填 `123456`，然后点【确认预约】 |
| 2. 自然语言 | 直接输入“明天下午3点两个人”“给老伴看看短发”“地址在哪”“我的预约” |
| 3. 图库 | 点发型轮播卡右上角【全部(21) ›】，会以一致的暖白 + 深青卡片风格打开全屏图库。可以切换分类、看大图、勾选两款对比，再点【选这款，带回对话】 |
| 4. 店家确认 | 在 `npm run dev` 的终端日志中，找到 `💈 新预约待确认 … http://localhost:3000/?m=…&t=…`，在新标签页打开该链接，然后点【确认接单】 |
| 5. 回到用户页 | 15 秒内会出现“✅ 店家已确认”，顶部也会出现预约状态条 |
| 6. 完成与评价 | 在商家页点【⏩ 自动完成】，用户页会出现评价卡。打星后，再回复一句感受 |
| 7. 店主绑定 | 运行 `npm run merchant:link`，打开输出的链接。之后用户页顶栏会出现“商家”入口（`/?m=list`） |
| 8. 自动化 | 运行 `npm run smoke`，执行 26 项端到端检查。⚠️ 它会清空本地数据库中的预约、对话和用户数据 |

## 常用脚本

| 命令 | 说明 |
|---|---|
| `npm run dev` / `build` / `start` | 开发、构建、启动 |
| `npm run typecheck` / `lint` | 类型检查、代码检查（含核心/场景分层规则） |
| `npm run db:local` | 启动本地内置 PostgreSQL |
| `npm run db:migrate` | 修改 `schema.prisma` 后生成并应用迁移（开发环境） |
| `npm run db:deploy` | 应用迁移（演示和生产环境） |
| `npm run db:seed` | 写入店铺、项目和发型种子数据（可重复执行） |
| `npm run cron:local` | 本地模拟每分钟定时任务 |
| `npm run merchant:link` | 生成店主绑定链接（7 天有效） |
| `npm run test:scene` | 单元测试：工具定义、场景插件、状态机引擎、场景注册表与任务前缀、令牌、时间解析 |
| `npm run test:plan` | 套餐额度、视频签名播放与计量、外链收敛、微信安全模式加解密、对账（需本地数据库已 `db:seed:rental`） |
| `npm test` | 依次运行全部测试套件（CI 同） |
| `npm run smoke` | 端到端冒烟测试（只能在本地数据库运行） |

## 环境变量

完整说明见 [.env.example](.env.example)。主要的模式开关如下：

| 变量 | 可选值 | 说明 |
|---|---|---|
| `LLM_MODE` | `mock` / `dashscope` | 选 `dashscope` 时需要填写 `DASHSCOPE_API_KEY`。调用失败时会自动降级为规则引擎 |
| `WECHAT_MODE` | `off` / `test` / `prod` | 测试号或正式服务号，需要填写 `WECHAT_APPID`、`WECHAT_SECRET`、`WECHAT_TOKEN`、`WECHAT_TPL_GENERIC` |
| `SMS_MODE` | `mock` / `aliyun` | `mock` 模式下验证码固定为 `123456`，通知只写日志。`aliyun` 模式尚未接入，见架构文档第 7 节 |
| `DEMO_MODE` | `true` / `false` | 开启后，可使用“快进”功能，商家链接只校验签名。正式上线前必须关闭 |
| `MEDIA_CDN_AUTH_KEY` 等 | 视频 CDN 签名与流量护栏，详见 [docs/PLAN_AND_QUOTA.md](docs/PLAN_AND_QUOTA.md) 与 [docs/VIDEO_CDN_GUARDRAILS.md](docs/VIDEO_CDN_GUARDRAILS.md) |
| `IMAGE_BASE_URL` | OSS Bucket 地址 | 留空时：`imageKeys` 里的完整 http(s) 地址直接使用（演示用 Unsplash 图），其余 key 用内置占位图 |

## 部署

### 演示环境：Vercel Hobby（免费）

1. 把代码推送到 GitHub，然后在 Vercel 导入项目。框架选择 Next.js，函数区域在 `vercel.json` 中已固定为 `sin1`。
2. 在 Neon 免费版创建新加坡地域的数据库：
   - Vercel 环境变量 `DATABASE_URL` 填带 `-pooler` 的连接池地址。
   - 本地 `DIRECT_DATABASE_URL` 填直连地址，然后执行 `npm run db:deploy && npm run db:seed`。
3. 在 Vercel 中配置环境变量：`APP_BASE_URL` 填演示域名；`SESSION_SECRET`、`TOKEN_SECRET`、`CRON_SECRET` 用 `openssl rand -hex 32` 生成；再按需填写 LLM 和微信相关变量。
4. 绑定演示域名。阿里云云解析中添加 CNAME，指向 Vercel 提供的地址。`*.vercel.app` 在国内通常无法访问。
5. 在 [cron-job.org](https://cron-job.org) 新建任务：
   - 每分钟执行一次，请求 `GET https://<演示域名>/api/cron/tick`
   - 请求头：`Authorization: Bearer <CRON_SECRET>`
6. 在微信测试号后台配置：
   - 网页授权域名：演示域名
   - 接口配置 URL：`https://<演示域名>/api/wechat`
   - 自定义模板，内容为 `{{title.DATA}} {{detail.DATA}} {{remark.DATA}}`

### 生产环境：阿里云（资质到位后）

```bash
# ECS 上（已安装 Docker），.env 中 DATABASE_URL 填 RDS 内网地址
docker compose build
docker compose run --rm migrate          # prisma migrate deploy
docker compose up -d                     # nginx + web + cron（每分钟 tick）
```

还需要完成以下配置：

- **域名**：把 `deploy/nginx/default.conf` 中的 `example.com` 换成已备案域名。
- **证书**：证书文件放到 `deploy/certs/`。
- **网页授权校验**：公众号 `MP_verify_*.txt` 校验文件放到 `deploy/wechat-verify/`。
- **公众号后台**：IP 白名单填写 ECS 公网 IP。

> ⚠️ 数据库会话时区必须是 UTC。迁移 `db_timezone_utc` 会自动设置，`/api/health` 也会检查。原因见架构文档第 4.8 节。
