# yintan-barber 系统分析与技术实现解析（二次开发入门版）

> 仓库：[StevenJiang2015/yintan-barber](https://github.com/StevenJiang2015/yintan-barber)（基于最新提交 `bdfae80`）
> 读法建议：先看 **第 1–3 章** 建立整体认识，再看 **第 4–6 章** 理解 Agent 与业务闭环，二次开发时直接跳到 **第 10 章**。

---

## 1. 一句话看懂这个系统

**用户在微信里像聊天一样预约理发：AI 负责“听懂并给出方案”，用户点按钮确认，后端用固定代码完成下单、通知、提醒和状态流转。**

> [!IMPORTANT]
> 整个项目最核心的设计思想，记住这三句话就够了：
> 1. **AI 提议，用户拍板，代码执行**：大模型**没有任何能力**创建或修改预约，只能查数据和生成“确认卡”。
> 2. **双通道**：按钮或卡片点击走**确定性通道**（不调用大模型）；自由文字走 **AI 通道**，AI 出故障时自动降级为**规则引擎**。
> 3. **核心与场景分离**：`src/core` 是通用 Agent 底座，`src/scenes/haircut` 是“理发”插件。以后做保洁、维修、租房，就是新增一个插件。

---

## 2. 总体架构

```mermaid
flowchart TB
  subgraph WX["微信 服务号/测试号"]
    MENU["菜单 / 关注回复"]
    TPL["模板消息"]
  end
  subgraph FE["前端 H5（Next.js 客户端组件）"]
    P1["页面1 / 对话页：用户模式 · 商家模式 · 评价"]
    P2["页面2 /gallery 图库（拦截路由浮层）"]
  end
  subgraph API["src/app/api 路由层（只做胶水）"]
    CHAT["/api/chat：NDJSON 流"]
    BIZ["/api/bookings/*：确定性业务"]
    CRON["/api/cron/tick：任务触发"]
    AUTH["/api/auth/wx/* · /api/wechat"]
  end
  subgraph SCENE["src/scenes/haircut 场景插件"]
    TOOLS["tools · prompt · fallback"]
    DOMAIN["workflow · domain：规则 · 时段 · 令牌"]
  end
  subgraph CORE["src/core 通用底座（不认识理发）"]
    AGENT["agent：对话管线 · 工具循环 · 降级"]
    WFE["workflow：状态机引擎"]
    JOBS["jobs：任务队列"]
    ADP["adapters：微信 · 短信 · 通知 · 审核"]
  end
  DB[("PostgreSQL")]
  LLM["阿里云百炼 qwen-plus"]

  MENU --> P1
  P2 -->|"选中带回"| P1
  P1 <--> CHAT --> AGENT --> TOOLS --> DOMAIN
  P1 --> BIZ --> DOMAIN --> WFE
  DOMAIN --> JOBS
  CRON --> JOBS --> ADP --> TPL
  AGENT -.-> LLM
  WFE --> DB
  JOBS --> DB
```

### 2.1 三层职责

| 层 | 负责 | 不负责 |
|---|---|---|
| **前端** | 对话、卡片渲染、点击交互 | 不保存业务状态。刷新后从 `/api/chat/history`、`/api/session` 恢复 |
| **Agent** | 理解意图、提取参数（时间/人数/款式）、调用**只读工具**、输出文字/卡片/快捷选项 | **不能下单、不能改状态** |
| **工作流** | 状态机、数据库约束、任务队列、通知 | 不依赖 AI 判断 |

### 2.2 技术栈

| 类别 | 选型 | 关键点 |
|---|---|---|
| 框架 | Next.js 16.5（App Router）+ React 19 + TS | 前后端同一项目 |
| 样式 | Tailwind CSS 4 | 移动优先、适老化（17px 正文、44px 按钮） |
| ORM / DB | Prisma 7.10 + PostgreSQL 17 | 本地内置 PG → Neon → 阿里云 RDS |
| 大模型 | `openai` SDK 直连百炼 OpenAI 兼容接口 | 没有用 Vercel AI SDK，流式协议自己控制 |
| 校验 | zod 4 | 一份 Zod 定义同时用于服务端校验和生成 JSON Schema |
| 令牌 | jose（HS256） | 会话 Cookie、提案令牌、商家链接、店主绑定 |

---

## 3. 目录结构与分层规则

### 3.1 目录职责速览

| 目录 | 职责 | 二次开发时 |
|---|---|---|
| [`src/core/`](https://github.com/StevenJiang2015/yintan-barber/tree/main/src/core) | **通用底座**：场景契约、对话管线、状态机、任务、令牌、手机号、适配器 | 一般不改；只有沉淀通用能力时才改 |
| [`src/core/agent/`](https://github.com/StevenJiang2015/yintan-barber/tree/main/src/core/agent) | `chat.ts` 对话管线、`runner.ts` 三通道执行、`tool.ts` 工具定义、`parse.ts` 中文时间解析 | 理解 Agent 必读 |
| [`src/core/adapters/`](https://github.com/StevenJiang2015/yintan-barber/tree/main/src/core/adapters) | 微信、短信、通知、内容审核，均通过 `*_MODE` 切换 mock/真实 | 接阿里云短信、内容安全时改这里 |
| [`src/scenes/haircut/`](https://github.com/StevenJiang2015/yintan-barber/tree/main/src/scenes/haircut) | **理发场景插件**：提示词、工具、规则兜底、状态规则、卡片、UI | 业务改动主要在这里 |
| [`src/scenes/index.ts`](https://github.com/StevenJiang2015/yintan-barber/blob/main/src/scenes/index.ts) · `cards.ts` · `ui.ts` | 场景**注册表**（服务端 / 卡片类型 / 前端渲染器） | 新增场景各加一行 |
| [`src/app/`](https://github.com/StevenJiang2015/yintan-barber/tree/main/src/app) | 页面 + API 路由，**只做胶水**（鉴权、取参数、调用场景） | 新增接口时改 |
| [`src/components/`](https://github.com/StevenJiang2015/yintan-barber/tree/main/src/components) | 对话外壳 `chat/`、通用卡片 `cards/`、图库 `gallery/`、商家面板 `merchant/` | 改页面样式与交互 |
| [`prisma/`](https://github.com/StevenJiang2015/yintan-barber/tree/main/prisma) | `schema.prisma`（分“核心”与“场景”两段）、迁移、种子数据 | 改表结构 |
| [`scripts/`](https://github.com/StevenJiang2015/yintan-barber/tree/main/scripts) | 本地 DB、本地 cron、商家绑定链接、单测、冒烟测试 | 写测试 |
| [`docs/`](https://github.com/StevenJiang2015/yintan-barber/tree/main/docs) | 架构、最佳实践、Roadmap、评估 | 深入阅读 |

### 3.2 依赖方向（ESLint 强制）

```mermaid
flowchart LR
  APP["src/app"] --> SC["src/scenes"]
  APP --> CMP["src/components"]
  CMP --> SC
  SC --> CORE["src/core"]
  CMP --> CORE
  CORE -.->|"禁止"| SC
  SC -.->|"禁止 跨场景引用"| SC2["其他场景"]
```

> [!WARNING]
> - `core` **不能** import `scenes`/`components`/`app`，违反时 `npm run lint` 直接报错（见 [eslint.config.mjs](https://github.com/StevenJiang2015/yintan-barber/blob/main/eslint.config.mjs)）。
> - 场景之间**不能**互相 import 内部实现。多个场景都要用的能力，应下沉到 `core`。
> - `scenes/<x>/cards.ts` 会被前端引用，**不能**引入数据库或 Node 模块。

---

## 4. Agent 运行机制（核心中的核心）

### 4.1 一轮对话的完整流程

入口是 [`/api/chat`](https://github.com/StevenJiang2015/yintan-barber/blob/main/src/app/api/chat/route.ts)，它调用 [`handleChatTurn`](https://github.com/StevenJiang2015/yintan-barber/blob/main/src/core/agent/chat.ts)：

```mermaid
sequenceDiagram
  participant U as 用户（前端）
  participant C as handleChatTurn
  participant S as 场景 haircut
  participant L as qwen-plus
  participant DB as 数据库

  U->>C: POST /api/chat {text 或 action}
  C->>C: 限流（20次/分钟）+ 内容审核 + 动作 Zod 校验
  C->>DB: 保存用户消息（卡片点击也转成可见气泡）
  C->>S: loadContext（门店 + 草稿槽位）
  alt 按钮/卡片动作 action
    C->>S: runAction（确定性，不调大模型）
  else 自由文字 text
    C->>S: interceptText（如评价后的感受收集）
    alt LLM_MODE=dashscope
      C->>L: 系统提示词 + 最近16条历史 + 工具定义
      loop 最多 N 轮工具调用
        L-->>C: 文字流 / tool_calls
        C->>S: 执行只读工具，得到 result + cards
        C->>L: 回传 result（卡片只给精简摘要）
      end
    else mock 或 LLM 失败/超时20秒
      C->>S: runFallback 规则引擎
    end
  end
  C-->>U: NDJSON 流：text / card / suggest
  C->>DB: 保存槽位 + AI 回复
  C-->>U: done
```

### 4.2 三条执行通道（[runner.ts](https://github.com/StevenJiang2015/yintan-barber/blob/main/src/core/agent/runner.ts)）

| 通道 | 触发条件 | 是否调用大模型 | 函数 |
|---|---|---|---|
| **确定性通道** | 快捷按钮、点发型卡、选时段卡 | ❌ | `runSceneAction` → `scene.runAction` |
| **AI 通道** | 自由文字 + `LLM_MODE=dashscope` | ✅ 流式 Function Calling | `runSceneLLM` |
| **降级通道** | `LLM_MODE=mock`，或 LLM 报错/超时 | ❌ 规则 + 中文时间解析 | `scene.runFallback` |

> [!TIP]
> 降级通道能理解“明天下午3点两个人”“下周六三点半”“给老伴看看短发”这类表达，**没有 API Key 也能完整演示**。开发调试时建议先用 `mock`。

### 4.3 工具：AI 能做什么、不能做什么

工具由 [`defineTool`](https://github.com/StevenJiang2015/yintan-barber/blob/main/src/core/agent/tool.ts) 定义。**`kind` 只允许 `read`（只读）或 `propose`（提议）**，写成其他值时启动就会报错。

| 工具（[tools.ts](https://github.com/StevenJiang2015/yintan-barber/blob/main/src/scenes/haircut/tools.ts)） | 类型 | 作用 | 产出卡片 |
|---|---|---|---|
| `searchStyles` | read | 按性别/标签搜发型 | `styles` 轮播 |
| `getShopInfo` | read | 门店地址、营业时间、电话 | `shop` |
| `checkAvailability` | read | 查真实空闲时段 | `slot_picker` |
| `updateBookingDraft` | read（只改对话槽位） | 记录款式/日期/时间/人数，返回还缺什么 | — |
| `prepareBooking` | **propose** | 校验时段，签发**提案令牌**（10 分钟有效） | `booking_confirm` 确认卡 |
| `getMyBookings` | read | 查我的预约 | `booking_status` |
| `suggestReplies` | read | 给出快捷回复胶囊 | — |

> [!IMPORTANT]
> **卡片由工具从数据库生成，大模型只拿到精简后的结果文本。** 所以 AI 不可能“编造”价格、时段或发型图片。

### 4.4 对话记忆

- `Conversation` 表按 **(用户, 场景)** 唯一，`slots` 字段（JSON）保存预约草稿（款式、日期、时间、人数等）。
- `Message` 表保存每条消息，包括 `cards` 和 `suggestions`，**对话就是状态日志**，刷新可完整回放。
- 调用 LLM 时取最近 16 条历史，卡片通过 `formatCardForLLM` 压缩成一句摘要。

---

## 5. 卡片协议与前端渲染

### 5.1 流式协议（NDJSON，每行一个 JSON）

```json
{"t":"text","d":"给你挑了几款👇"}
{"t":"card","d":{"type":"styles","items":[...],"total":21}}
{"t":"suggest","d":["我要预约","查看全部发型"]}
{"t":"done","id":"<消息ID>"}
```

### 5.2 9 种卡片

| 归属 | 类型 | 用途 |
|---|---|---|
| 核心 | `notice` | 系统状态通知（带 `refId` 关联预约） |
| 理发 | `styles` | 发型横向自动轮播，“全部 N 款”跳图库 |
| 理发 | `picked_style` | 已选款式摘要 |
| 理发 | `slot_picker` | 理发师、人数、未来 3 天余量、时段网格 |
| 理发 | `shop` | 门店信息 |
| 理发 | `booking_confirm` | 确认卡（费用、时长、**手机验证码绑定**、隐私同意） |
| 理发 | `booking_status` | 电子预约凭证（状态色条、预约码、取消/重约） |
| 理发 | `area` | 选择居住片区 |
| 理发 | `review` | 服务完成后打星评价 |

### 5.3 渲染链路

```mermaid
flowchart LR
  MSG["消息里的 card"] --> CV["components/cards/CardView.tsx"]
  CV -->|"type = notice"| NC["NoticeCard"]
  CV -->|"其他 type"| REG["scenes/ui.ts 渲染器注册表"]
  REG --> HC["scenes/haircut/ui/CardView.tsx"]
  HC --> SC["StyleCards / SlotPickerCard / BookingCards / ShopCard"]
```

> [!TIP]
> 理发场景的渲染器用 `CardRendererMap<HaircutCard>` 声明，**少写任何一种卡片类型都会编译报错**，新增卡片时不容易漏。

---

## 6. 确定性预约闭环

### 6.1 从“AI 提议”到“真正下单”

```mermaid
sequenceDiagram
  participant U as 用户
  participant AI as Agent
  participant API as POST /api/bookings
  participant TX as 数据库事务

  AI->>AI: prepareBooking 校验时段
  AI-->>U: 确认卡（内含 HMAC 提案令牌，10分钟）
  U->>API: {token, idempotencyKey, phone, code}
  API->>API: 幂等检查 → 验证令牌归属 → 时间未过 → 进行中预约数上限
  API->>TX: 开启事务
  TX->>TX: 验证码 → 绑定手机号
  TX->>TX: 选空闲理发师 → INSERT Booking（排他约束兜底）
  TX->>TX: 写任务：通知店主/用户、10分钟催单、30分钟超时
  TX-->>API: 提交
  API-->>U: notice + booking_status + area 卡片
```

> [!IMPORTANT]
> **服务端只信任令牌中的时间、项目和价格，不信任前端传参。** 代码见 [`createBooking`](https://github.com/StevenJiang2015/yintan-barber/blob/main/src/scenes/haircut/domain/booking.ts#L97-L166)。

### 6.2 预约状态机

规则在 [haircut/workflow.ts](https://github.com/StevenJiang2015/yintan-barber/blob/main/src/scenes/haircut/workflow.ts)，引擎在 [core/workflow.ts](https://github.com/StevenJiang2015/yintan-barber/blob/main/src/core/workflow.ts)。

```mermaid
stateDiagram-v2
  [*] --> PENDING: 用户确认预约
  PENDING --> CONFIRMED: 店家确认
  PENDING --> REJECTED: 店家拒绝
  PENDING --> EXPIRED: 系统 30 分钟未确认
  PENDING --> CANCELLED: 用户取消
  CONFIRMED --> COMPLETED: 店家点完成 / 系统结束后2小时
  CONFIRMED --> NO_SHOW: 店家标记未到店
  CONFIRMED --> CANCELLED: 用户取消（开始前至少2小时）
  COMPLETED --> [*]: 触发评价
```

**所有状态变化只能通过 `transition()` → `runWorkflowTransition()`**，在一个事务内完成：

```mermaid
flowchart LR
  A["1 校验执行者权限"] --> B["2 SELECT FOR UPDATE 行锁"] --> C["3 校验状态 + 守卫"] --> D["4 更新状态 + 写 BookingEvent"] --> E["5 副作用：写/作废任务、追加对话通知"]
```

场景只需要声明三样东西：**规则表**（from/to/允许谁）、**守卫**、**副作用**。

### 6.3 防超卖：数据库兜底

```sql
EXCLUDE USING gist ("stylistId" WITH =, tstzrange("startAt","endAt",'[)') WITH &&)
WHERE ("status" IN ('PENDING','CONFIRMED'));
```

同一理发师的有效预约时间段**在数据库层不可能重叠**。两人同时抢同一时段，只有一个成功，另一个返回 `409 slot_taken`（冒烟测试已验证）。

### 6.4 异步任务队列

[`core/jobs.ts`](https://github.com/StevenJiang2015/yintan-barber/blob/main/src/core/jobs.ts) 是通用队列；处理器在 [haircut/domain/handlers.ts](https://github.com/StevenJiang2015/yintan-barber/blob/main/src/scenes/haircut/domain/handlers.ts)。

| 任务 `haircut.*` | 时机 | 执行内容（执行前会重新读取状态，保证幂等） |
|---|---|---|
| `notify` | 立即（`after()` 在响应后触发） | 给店主/用户发对应事件通知 |
| `merchant_reminder` | 创建后 10 分钟 | 仍为 PENDING 时再提醒店主 |
| `expire_booking` | 创建后 30 分钟 | 仍为 PENDING 时改为 EXPIRED，通知用户换时间 |
| `remind_user` | 开始前 1 天 / 2 小时 | 已确认时发提醒 |
| `auto_complete` | 结束后 2 小时 | 自动完成并发送评价邀请 |

- 用 `FOR UPDATE SKIP LOCKED` 领取任务，多实例也不会重复执行。
- 失败后指数退避，最多重试 5 次；卡在 RUNNING 超过 5 分钟会被回收。
- 触发方式：本地 `npm run cron:local`；演示环境用 cron-job.org 每分钟请求 `/api/cron/tick`；生产环境用 compose 里的 cron 容器。

> [!NOTE]
> 任务和业务数据**在同一个事务里写入**（事务内发件箱模式）：预约成功，通知就一定会发；预约失败，通知就一定不会发。

---

## 7. 通知闭环与身份会话

### 7.1 通知

```mermaid
flowchart LR
  EV["事件 {event, title, detail, remark, url}"] --> N["notifier 适配器"]
  N -->|"用户"| W1["微信模板消息"]
  W1 -.->|"失败或无 openid"| S1["短信"]
  N -->|"店主"| W2["模板消息 + 短信 + 企业微信机器人"]
  N --> LOG[("NotifyLog 投递记录")]
```

- mock 模式下，在终端或 `NotifyLog` 表里就能看到“发出了什么”，包括商家操作链接。
- 切换到正式服务号时，只需修改 [adapters/wechat.ts](https://github.com/StevenJiang2015/yintan-barber/blob/main/src/core/adapters/wechat.ts) 里 `toTemplateData` 的模板映射。

### 7.2 身份

| 环境 | 方式 |
|---|---|
| 微信内 | [proxy.ts](https://github.com/StevenJiang2015/yintan-barber/blob/main/src/proxy.ts) 检测到无 `yb_sid` Cookie → `snsapi_base` 静默授权拿 openid → 签发 httpOnly 会话 |
| 非微信浏览器 | 匿名用户 + Cookie，通知只走短信 |
| 手机号 | 只在点击“确认预约”时，在确认卡内验证绑定，绑一次即可 |

### 7.3 商家模式（同在页面 1）

| URL | 用途 |
|---|---|
| `/?m=<预约ID>&t=<签名>` | 店家从通知打开：确认 / 拒绝（选原因）/ 完成 / 未到店 |
| `/?m=list` | 已绑定店主查看待确认、已确认列表 |
| `/?mb=<绑定令牌>` | 首次绑定店主（`npm run merchant:link` 生成） |

> [!NOTE]
> 正式环境要求操作人必须是已绑定的店主，链接被转发也无法操作；`DEMO_MODE=true` 时，持有有效签名链接即可操作，方便合作伙伴体验。

---

## 8. 数据模型

[schema.prisma](https://github.com/StevenJiang2015/yintan-barber/blob/main/prisma/schema.prisma) 分为【核心】和【场景】两段：

```mermaid
erDiagram
  User ||--o{ Booking : "下单"
  User ||--o{ Conversation : "每个场景一个"
  Conversation ||--o{ Message : "包含"
  Shop ||--o{ Stylist : "拥有"
  Shop ||--o{ Service : "提供"
  Service ||--o{ Style : "包含款式"
  Shop ||--o{ Booking : "接单"
  Stylist ||--o{ Booking : "服务"
  Booking ||--o{ BookingEvent : "状态流水"
  Booking ||--o| Review : "评价"
```

| 分类 | 表 | 说明 |
|---|---|---|
| 核心 | `User` `Conversation` `Message` | 用户、对话（`slots` 存草稿）、消息（含卡片） |
| 核心 | `Job` `NotifyLog` `SmsCode` `WxToken` | 任务队列、通知记录、验证码、微信 access_token 缓存 |
| 场景 | `Shop` `Stylist` `Service` `Style` | 门店、理发师、服务项目、发型 |
| 场景 | `Booking` `BookingEvent` `Review` | 预约（带排他约束）、状态流水、评价 |

> [!WARNING]
> 数据库时区必须是 **UTC**（迁移 `db_timezone_utc` 已设置），否则所有时间偏移 8 小时。`/api/health` 会检查时区，不对时返回 500。展示时间统一用 [core/time.ts](https://github.com/StevenJiang2015/yintan-barber/blob/main/src/core/time.ts) 转成上海时间。

---

## 9. 用户视角的完整闭环

```mermaid
flowchart TD
  A["打开对话页：欢迎语 + 发型轮播 + 快捷按钮"] --> B{"怎么开始"}
  B -->|"点看发型 / 点轮播"| C["styles 卡片"]
  B -->|"输入文字"| C
  C -->|"直接点选"| D["picked_style + slot_picker"]
  C -->|"查看全部"| G["/gallery 图库：分类 · 放大 · 对比"]
  G -->|"带回对话"| D
  D --> E["选时段 / 人数（也可用文字说）"]
  E --> F["booking_confirm：验证手机号 + 确认"]
  F --> H["PENDING：通知店主"]
  H -->|"店主在商家模式确认"| I["CONFIRMED：通知用户，提前1天/2小时提醒"]
  H -->|"30分钟未处理"| X["EXPIRED：提示换时间"]
  I --> J["COMPLETED：对话内 review 卡片打星 + 一句话感受"]
```

---

## 10. 二次开发指南（重点）

### 10.1 本地跑起来

```bash
npm install
cp .env.example .env          # 默认 LLM_MODE=mock、SMS_MODE=mock、WECHAT_MODE=off
npm run db:local              # 内置 PG17，无需 Docker（保持运行）
npm run db:migrate && npm run db:seed
npm run dev                   # 另开终端
npm run cron:local            # 另开终端，驱动任务队列
```

### 10.2 环境开关（[.env.example](https://github.com/StevenJiang2015/yintan-barber/blob/main/.env.example)）

| 变量 | 取值 | 作用 |
|---|---|---|
| `LLM_MODE` | `mock` / `dashscope` | 规则引擎 / 百炼大模型 |
| `WECHAT_MODE` | `off` / `test` / `prod` | 关闭 / 测试号 / 正式服务号 |
| `SMS_MODE` | `mock` / 真实 | 短信只打印 / 阿里云短信 |
| `DEMO_MODE` | `true` / `false` | 演示功能（快进按钮、宽松商家鉴权）；**上线必须关** |
| `IMAGE_BASE_URL` | 空 / OSS 域名 | 发型图来源 |
| `SESSION_SECRET` `TOKEN_SECRET` `CRON_SECRET` | 随机串 | **上线前必须更换** |

### 10.3 常见修改点速查

| 我想… | 改哪里 |
|---|---|
| 调整 AI 语气、话术、规则 | [haircut/prompt.ts](https://github.com/StevenJiang2015/yintan-barber/blob/main/src/scenes/haircut/prompt.ts) |
| 让 AI 多一个查询能力 | [haircut/tools.ts](https://github.com/StevenJiang2015/yintan-barber/blob/main/src/scenes/haircut/tools.ts) 新增 `defineTool`（`kind: "read"`），加入 `haircutTools` |
| 无 AI 时理解更多说法 | [haircut/fallback.ts](https://github.com/StevenJiang2015/yintan-barber/blob/main/src/scenes/haircut/fallback.ts)、[core/agent/parse.ts](https://github.com/StevenJiang2015/yintan-barber/blob/main/src/core/agent/parse.ts) |
| 改快捷按钮 / 卡片点击后的行为 | `haircut/cards.ts`（动作 schema）+ `fallback.ts` 的 `runHaircutAction` |
| 新增一种卡片 | ① `haircut/cards.ts` 加类型 ② `ui/` 写组件 ③ `ui/CardView.tsx` 注册（漏写会编译报错）④ 工具里产出 ⑤ `formatHaircutCardNote` 加摘要 |
| 改取消规则、超时时长 | [haircut/workflow.ts](https://github.com/StevenJiang2015/yintan-barber/blob/main/src/scenes/haircut/workflow.ts)（守卫）、`Shop.confirmTimeoutMin` |
| 新增一个定时任务 | `haircut/domain/handlers.ts` 加处理器，在事务里用 `enqueueJob` 写入 |
| 改通知文案或通道 | `haircut/domain/notify.ts`、`core/adapters/notifier.ts` |
| 接入阿里云短信 | `core/adapters/sms.ts` 的 `aliyunSend` |
| 改发型、门店、价格数据 | [prisma/seed.ts](https://github.com/StevenJiang2015/yintan-barber/blob/main/prisma/seed.ts) 或直接改数据库 |
| 改页面布局样式 | `components/chat/*`、`components/gallery/Gallery.tsx`、`components/merchant/MerchantPanel.tsx` |

> [!CAUTION]
> **不要**给 AI 工具增加写库能力（比如“直接创建预约”）。所有写操作必须走 `/api/bookings/*` → `transition()`，这是整个系统可靠性的基础。

### 10.4 新增一个场景（以“上门保洁”为例）

```mermaid
flowchart TD
  S1["1 复制 scenes/haircut 结构为 scenes/cleaning"] --> S2["2 写 cards.ts：场景 id、卡片类型、动作 schema、槽位"]
  S2 --> S3["3 写 prompt.ts、tools.ts（只读 + 1 个 propose）、fallback.ts"]
  S3 --> S4["4 写 workflow.ts：状态规则、守卫、副作用 + domain/"]
  S4 --> S5["5 index.ts 用 defineScene 组装，提供 jobHandlers"]
  S5 --> S6["6 注册：scenes/index.ts · scenes/cards.ts · scenes/ui.ts 各加一行"]
  S6 --> S7["7 schema.prisma 场景段加表 + 约束，npm run db:migrate"]
  S7 --> S8["8 前端请求带 scene: cleaning"]
  S8 --> S9["9 scene.test.ts 补单测，仿照 smoke.mjs 写端到端测试"]
```

`Scene` 接口（[core/scene.ts](https://github.com/StevenJiang2015/yintan-barber/blob/main/src/core/scene.ts)）需要实现的成员：

| 成员 | 作用 |
|---|---|
| `id` `name` | 场景标识（小写字母、数字、连字符） |
| `actionSchema` | 按钮或卡片动作的 Zod 校验 |
| `tools` | 暴露给大模型的工具（只能 read / propose） |
| `loadContext` | 加载本轮上下文（门店、草稿槽位等） |
| `systemPrompt` | 生成系统提示词 |
| `formatCardForLLM` | 卡片压缩成文本摘要 |
| `runAction` | 确定性通道 |
| `runFallback` | 降级规则引擎 |
| `userMessageForAction` | 把点击转成用户侧可见气泡 |
| `interceptText`（可选） | 前置文本拦截 |
| `jobHandlers`（可选） | 异步任务处理器 |
| `fallbackSuggestions` `emptyReplyText` | 兜底选项与回复 |

> [!WARNING]
> 目前对话页外壳（`components/chat`、`gallery`、`merchant`）和部分路由（`/api/session`、`/api/bookings/*`、`/api/styles`）**仍是理发专用**。做第二个场景前，建议先完成 Roadmap 的 Phase 1 解耦，否则需要单独复制页面和路由。

### 10.5 改完代码后必跑的检查

| 命令 | 检查内容 |
|---|---|
| `npm run typecheck` | 类型检查（会先执行 `next typegen`） |
| `npm run lint` | 代码规范 + **分层依赖规则** |
| `npm run test:scene` | 场景单测：Zod 转 JSON Schema、拒绝写工具、模拟保洁场景等 |
| `npm run smoke` | 26 项端到端冒烟（需要先启动 dev 和 DB），包括并发抢同一时段 |
| `npm run build` | 生产构建 |

---

## 11. 部署三阶段

```mermaid
flowchart LR
  L["本地开发：dev + 内置PG + cron:local；全部 mock"] --> D["演示：Vercel Hobby sin1 + Neon + cron-job.org；微信测试号"]
  D --> P["正式：阿里云 ECS docker compose（nginx+web+cron）+ RDS + OSS；正式服务号 + 阿里云短信"]
```

**迁移时不改业务代码**：只需修改环境变量，然后执行 `prisma migrate deploy`、`pg_dump/pg_restore`、`ossutil sync`。

> [!NOTE]
> `Dockerfile` / `docker-compose.yml` 已提供，但**Docker 构建尚未实际验证**，迁移到阿里云前需要先跑一遍。

---

## 12. 已知短板与建议优先级

| 优先级 | 事项 | 原因 / 位置 |
|---|---|---|
| **P0（接第 2 家店前）** | 多商家正确性：商家鉴权、建单都改为基于预约所属 `shopId`，不再用默认店铺 `getShop()` | 存在越权或错店落库风险（Roadmap Phase 0） |
| **P0（正式上线前）** | 关闭 `DEMO_MODE`，更换全部密钥 | 演示模式下商家鉴权较宽松 |
| P1 | 接入阿里云短信 `aliyunSend`、内容安全 `moderation.ts` | 目前是占位实现 |
| P1 | 正式服务号消息加解密 + 模板映射；发型图迁到 OSS | 生产必需 |
| P1 | 验证 Docker 构建 | 尚未验证 |
| P2 | 限流改为数据库或 Redis 实现 | 当前为进程内限流，多实例不可靠 |
| P2 | 增加 AgentTrace（工具调用轨迹、耗时、token 成本） | 可观测性 |
| P2 | 隐私政策文案、180 天对话清理、AI 评价摘要 `Review.aiSummary` | 合规与运营 |
| P3 | 外壳与路由去理发化（Phase 1）→ 落地保洁场景（Phase 2） | 平台化 |

> [!TIP]
> 建议的二次开发顺序：**先用 mock 模式把代码读懂、跑通 smoke** → 修 P0 → 接真实短信、微信、OSS 并部署演示 → 再做平台化和第二个场景。

### 延伸阅读

- [docs/ARCHITECTURE.md](https://github.com/StevenJiang2015/yintan-barber/blob/main/docs/ARCHITECTURE.md)：完整架构说明
- [docs/AGENTIC_PLAYBOOK.md](https://github.com/StevenJiang2015/yintan-barber/blob/main/docs/AGENTIC_PLAYBOOK.md)：7 个设计模式与最佳实践清单
- [docs/AGENTIC_ROADMAP.md](https://github.com/StevenJiang2015/yintan-barber/blob/main/docs/AGENTIC_ROADMAP.md)：多场景演进路线
