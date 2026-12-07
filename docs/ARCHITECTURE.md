# 技术架构与设计说明（V1.0 框架）

> 对应方案：[barber_booking_tech_plan_v2.md](./barber_booking_tech_plan_v2.md)（Vercel 演示优先 + 两页面前端）。本文说明**已落地的框架**怎么实现方案、在哪些地方做了调整，以及上线前还差什么。

---

## 0. 三个确认问题的结论

### 0.1 域名：在阿里云（万网）购买 —— 建议买 **两个**

| 用途 | 建议 | 说明 |
|---|---|---|
| **A. 正式域名**（`.com` / `.cn`） | 现在就买，**同时开始 ICP 备案** | 备案主体必须与将来的服务号、短信签名一致（企业或个体工商户）。阿里云 ICP 备案需要一台阿里云**中国内地**服务器（ECS 或轻量应用服务器）作为“备案服务号”，可以提前买一台最低配。 |
| **B. 演示域名**（`.top` / `.xyz` / `.com` 均可，十几元/年） | 现在就买，CNAME 到 Vercel | 演示期解析到境外（Vercel）**不需要备案**。 |

**为什么不建议只用一个域名**：很多地区的管局要求在备案审核期间网站暂停访问；备案通过后，域名也应解析到完成备案的境内服务器。如果用同一个域名同时做境外演示和 ICP 备案，可能导致备案被驳回。具体以阿里云备案系统提示为准。

**购买后的步骤**：

1. **域名实名认证**：在阿里云创建“域名信息模板”并完成实名，通常需要 1–3 个工作日。实名完成前，域名不能解析。
2. **配置演示域名解析**：在阿里云云解析中添加记录，例如 `demo.你的域名`，类型为 CNAME，值填 Vercel 项目 Domains 页面显示的地址（通常是 `cname.vercel-dns.com`）。
3. **配置微信测试号**：
   - 网页授权域名填写 `demo.你的域名`，不要带 `https://`。
   - 接口配置 URL 填写 `https://demo.你的域名/api/wechat`。
   - Token 与 `.env` 中的 `WECHAT_TOKEN` 保持一致。
4. **上线前实测**：用国内 4G 手机，在微信内打开演示域名，确认可以正常访问。如果不稳定，切换到方案 B，即阿里云香港轻量服务器 + 本仓库 `docker-compose.yml`。

### 0.2 不使用 Vercel Pro，改用免费方案（已在框架中落实）

| Pro 能力 | 免费替代 | 框架中的实现 |
|---|---|---|
| 每分钟 Cron | **cron-job.org**（免费）每分钟请求 `/api/cron/tick`，请求头 `Authorization: Bearer <CRON_SECRET>` | `src/app/api/cron/tick/route.ts`；`vercel.json` 中只保留 Hobby 允许的**每日 1 次**兜底任务 |
| 即时通知 | `after()` 在请求返回后立即处理任务，不依赖 Cron | `src/app/api/bookings/route.ts`、`.../action/route.ts` |
| 函数时长 | 对话接口设置 `maxDuration = 60` | 符合 Hobby 限制 |
| 数据库 | **Neon 免费版**（新加坡）；Vercel 函数区域 `sin1` 与之对应 | `vercel.json` |

**风险提示**：Vercel Hobby 条款限定为**个人、非商业**用途。小范围给合作伙伴演示一般问题不大。如果你介意这个条款，或者国内访问不稳定，可以使用**方案 B：阿里云香港轻量服务器**，约几十元/月，不需要备案，直接使用本仓库的 `Dockerfile` 和 `docker-compose.yml`，与正式生产环境部署方式一致。

### 0.3 店家确认放在页面 1 的商家模式（已实现）

| URL | 场景 | 表现 |
|---|---|---|
| `/?m=<预约ID>&t=<签名>` | 店家通过模板消息或短信打开 | 预约摘要 +【确认】【拒绝（选原因）】；已确认的预约显示【已完成】【未到店】；演示模式下还有“快进”按钮 |
| `/?m=list` | 已绑定的店主 | 待确认列表、今天起的已确认列表（用户模式顶栏也有“商家”入口） |
| `/?mb=<绑定令牌>` | 首次绑定店主（`npm run merchant:link` 生成） | 把当前微信用户或会话绑定为店主 |

**鉴权**：

- 正式环境：打开商家链接的人必须是已绑定的店主（`ownerUserId` 或 `ownerOpenid`）。链接被转发后，其他人也无法操作。
- 演示环境（`DEMO_MODE=true`）：只要持有有效签名链接就能操作，方便合作伙伴用任意手机体验店主角色。

---

## 1. 总体架构

```mermaid
flowchart TB
  subgraph WX["微信（测试号 → 正式服务号）"]
    M["菜单 / 关注回复链接"]
    T["模板消息（用户/店主）"]
  end
  subgraph FE["H5（Next.js 客户端组件）"]
    P1["页面1 /：对话 + 卡片<br/>用户模式 / 商家模式 / 评价"]
    P2["页面2 /gallery：图库<br/>（拦截路由全屏层）"]
  end
  subgraph BE["Next.js Route Handlers（同一项目）"]
    CHAT["/api/chat<br/>NDJSON 流"]
    BIZ["/api/bookings/*<br/>确定性业务接口"]
    TICK["/api/cron/tick"]
    WXCB["/api/wechat、/api/auth/wx/*"]
  end
  subgraph SCENE["src/scenes/haircut（场景插件）"]
    ST["tools · prompt · fallback<br/>只读工具 / 规则兜底"]
    WF["workflow · domain<br/>状态规则 · 可用时段 · 提案令牌"]
  end
  subgraph CORE["src/core（与场景无关）"]
    AG["agent：对话管线 · 工具循环 · 降级"]
    SM["workflow：通用状态机引擎"]
    JOB["jobs：Job 表 + SKIP LOCKED"]
    AD["adapters：wechat · sms · notifier · moderation"]
  end
  DB[("PostgreSQL<br/>本地内置 / Neon / RDS")]
  LLM["阿里云百炼 qwen-plus"]
  OSS["OSS（发型图）"]

  M --> P1
  P1 <--> CHAT --> AG --> ST --> WF
  P1 --> BIZ --> WF --> SM
  WF --> JOB
  P2 -->|选中带回| P1
  TICK --> JOB --> AD --> T
  AG -.-> LLM
  WF --> DB
  JOB --> DB
  P1 -.图片.-> OSS
```

**三层职责**（和最初方案一致）：

1. **前端**：负责对话、卡片渲染和交互，不保存业务状态。刷新页面后，从 `/api/chat/history` 和 `/api/session` 恢复。
2. **Agent**：负责理解用户、提取参数、调用**只读工具**，并生成文字、卡片和快捷选项。**没有任何工具能创建或修改预约。**
3. **工作流**：负责状态机、数据库约束、任务表和通知，全部由确定性代码完成。

---

## 2. 技术栈与选型说明

| 层 | 选型 | 说明（含相对 v2 的调整） |
|---|---|---|
| 框架 | **Next.js 16.5（App Router，Turbopack）** + React 19 + TypeScript | 使用默认开启的 `cacheComponents`：页面是静态外壳，数据由客户端加载。返回上一页时，Activity 会保留对话状态 |
| 样式 | Tailwind CSS 4 | 移动端优先；正文 17px，按钮高度不低于 44px（适老化） |
| ORM | **Prisma 7.10**（`prisma-client` 生成器 + `@prisma/adapter-pg`） | v2 写的是 Prisma，这里沿用。没有采用当时 `latest` 标签指向的 8.0 RC，选择了最新稳定版 |
| 数据库 | PostgreSQL 17（本地 `embedded-postgres`，不需要 Docker 或 Homebrew）→ Neon → RDS | 只使用标准 PG 功能，以及 Neon 和 RDS 都支持的 `btree_gist` |
| 大模型 | `openai` SDK 直连百炼 **OpenAI 兼容接口**（`qwen-plus`），使用流式 Function Calling | 没有使用 Vercel AI SDK：依赖更少，流式协议由项目自己控制，也方便后续改用其他兼容接口 |
| 校验 | zod 4 | 接口参数和工具参数都用它校验 |
| 鉴权 | `jose`（HS256） | 会话 Cookie 和业务令牌，包括提案、商家链接、店主绑定 |
| 部署 | Vercel Hobby（演示）/ Docker standalone（阿里云） | 同一份代码，通过 `BUILD_STANDALONE=1` 切换 |

---

## 3. 目录结构与分层

### 3.1 目录结构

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

### 3.2 分层与依赖规则（ESLint 强制）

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

### 3.3 新增一个场景的步骤（以“上门保洁”为例）

1. 新建 `src/scenes/cleaning/`，按 `haircut/` 的结构写：`cards.ts`（场景 id、卡片、动作、槽位）、`prompt.ts`、`tools.ts`（只读 + 一个提案工具）、`fallback.ts`、`workflow.ts`（状态规则 + 副作用）、`domain/`、`ui/CardView.tsx`。
2. 在 `index.ts` 用 `defineScene({...})` 组装，提供 `jobHandlers`。
3. 注册：`src/scenes/index.ts` 的 `entries` 加一行；`src/scenes/cards.ts` 把卡片类型并入 `Card`；`src/scenes/ui.ts` 合并渲染器。
4. 在 `schema.prisma` 的【场景】段新增业务表，用 `npm run db:migrate` 生成迁移；数据库层不变量（如同一保洁员同一时段不能接两单）写成约束。
5. 前端入口传 `scene: "cleaning"`（对话请求体、`/api/chat/history?scene=cleaning`）。
6. 在 `scripts/scene.test.ts` 补单测，复用 `scripts/smoke.mjs` 的模式写端到端测试。

> 目前对话页外壳（`components/chat`、`gallery`、`merchant`）和部分路由（`/api/session`、`/api/bookings/*`、`/api/styles`）仍是理发场景专用的。做第二个场景时，按需把页面外壳参数化，或为新场景单独提供页面与路由。

---

## 4. 核心设计

### 4.1 AI 的边界：从结构上保证 AI 不决定业务结果

```
用户文字 ──► Agent（规则引擎 或 qwen-plus）
               │ 只能调用：searchStyles / getShopInfo / checkAvailability /
               │          updateBookingDraft / prepareBooking / getMyBookings / suggestReplies
               ▼
         prepareBooking → 校验时段 → 签发「提案令牌」(HMAC, 10 分钟) → 确认卡
                                                       │
用户点击【确认预约】───────────────────────────────────┘
         ▼
 POST /api/bookings {token, idempotencyKey, phone, code}
         ▼  服务端只信任令牌中的时间/项目/价格，不信任前端
 事务：验证码 → 绑手机 → 选理发师 → INSERT（排他约束兜底）→ 写 Job
```

- **确定性通道**：快捷指令胶囊、发型轮播点选、时间槽选择卡（`pick_slot`）都**不调用大模型**。这样响应更快、不产生模型费用，而且 AI 故障时用户仍然可以完成预约。
- **降级**：`LLM_MODE=dashscope` 时，如果调用失败或超时（20 秒），自动切换到规则引擎，并提示“已切换为快捷模式”。
- **规则引擎（`LLM_MODE=mock`）**：没有 API Key 时，也能完整跑通演示。它能理解“明天下午3点两个人”“下周六三点半”“12月9号 15:00”“给老伴看看短发”等表达。

### 4.2 页面布局、视觉风格与卡片协议（核心 `src/core/cards.ts` + 场景 `src/scenes/haircut/cards.ts`）

- **布局与风格**：全站统一为暖白画布（`#FAF8F5` / `#EFECE6`）+ 深青主色（`teal-700`）+ 极简浅色吸顶顶栏（门店状态、地址、一键拨号、重置对话）。去掉顶部大横幅，将欢迎语与无缝自动轮播的精选发型卡直接融入对话流，**把绝大部分屏幕空间留给对话区**。`/gallery` 图库页与商家模式页采用一致的卡片视觉语言。
- **流式协议**：`/api/chat` 返回 **NDJSON** 流（另支持 `DELETE /api/chat/history` 清空当前场景对话与槽位，用于顶栏“重新开始对话”）：

```json
{"t":"text","d":"给你挑了几款👇"}
{"t":"card","d":{"type":"styles","items":[...],"total":21}}
{"t":"suggest","d":["我要预约","查看全部发型"]}
{"t":"done","id":"<消息ID>"}
```

共有 9 种卡片：
- 核心通用卡片 1 种：`notice`（系统状态通知，带 `refId` 关联业务实体）。
- 理发场景卡片 8 种：
  - `styles`：无缝自动横向轮播卡（支持暂停/继续与“全部 N 款”直达图库，展示封面图、标签、时长、名称、价格）。
  - `picked_style`：已选款式紧凑摘要卡（缩略图 + 价格 + 时长）。
  - `slot_picker`：到店时间选择卡（理发师胶囊、人数选择、未来 3 天真实余量状态、3×2 时段网格、当日已满一键跳下一天）。
  - `shop`、`booking_confirm`（含预计时长、费用、短信绑定与隐私同意）、`booking_status`（电子预约凭证卡：状态色条 + 预约码 + 完整明细 + 联系门店/取消/重约）、`area`、`review`。

前端 `components/cards/CardView.tsx` 先渲染通用卡片，其余按 `type` 查 `src/scenes/ui.ts` 的渲染器注册表；场景的渲染器映射用 `CardRendererMap<HaircutCard>` 声明，**漏写任何一种卡片类型都会编译报错**。

卡片数据**由工具从数据库生成**，大模型拿到的只是精简后的结果文本。

### 4.3 预约状态机（规则 `src/scenes/haircut/workflow.ts`，引擎 `src/core/workflow.ts`）

```
PENDING ──confirm(店家)──► CONFIRMED ──complete(店家/系统 +2h)──► COMPLETED → 评价
   ├─reject(店家)──► REJECTED            ├─no_show(店家)──► NO_SHOW
   ├─expire(系统 30min)──► EXPIRED       └─cancel(用户, 开始前≥2h)──► CANCELLED
   └─cancel(用户)──► CANCELLED
```

场景只声明三样东西（`haircutWorkflow: WorkflowSpec`）：**规则表**（`from` / `to` / 允许的执行者）、**守卫**（如开始前 2 小时内不能在线取消）、**事务内副作用**（写入或作废任务、在对话中追加通知）。

`transition()`（`src/scenes/haircut/domain/booking.ts`）调用核心的 `runWorkflowTransition()`，在同一个事务中完成：

1. 校验执行者是否有权执行该动作。
2. 使用 `SELECT … FOR UPDATE` 加行锁并读取预约。
3. 校验当前状态是否允许转换，执行守卫。
4. 更新预约状态，写入 `BookingEvent`。
5. 执行副作用。

**所有状态变化都只能通过这个函数完成。** 新场景复用同一个引擎，只需写自己的规则表、守卫与副作用。

### 4.4 防超卖：数据库层强制保证

```sql
ALTER TABLE "Booking" ADD CONSTRAINT "booking_no_overlap"
  EXCLUDE USING gist ("stylistId" WITH =, tstzrange("startAt","endAt",'[)') WITH &&)
  WHERE ("status" IN ('PENDING','CONFIRMED'));
```

应用层会先挑选空闲理发师；如果并发请求同时提交，再由数据库约束兜底，冲突时返回 `409 slot_taken`。冒烟测试已验证：**两个用户同时提交同一时段，只有一个成功。**

**MVP 简化**：一次预约占用 1 位理发师，时长 = 项目时长 × 人数。首期为 1 位默认理发师；增加理发师只需在 `Stylist` 表中插入数据，可约容量会自动增加。

### 4.5 可移植的异步任务（队列 `src/core/jobs.ts`，处理器 `src/scenes/haircut/domain/handlers.ts`）

任务类型存库时带场景前缀（如 `haircut.notify`）。核心的 `processDueJobs(handlers)` 不认识任何业务，处理器表由 `src/scenes/index.ts` 汇总各场景的 `jobHandlers` 生成（`runDueJobs()`）。

| 任务（`haircut.*`） | 时机 | 处理（执行前会重新读取状态，保证幂等） |
|---|---|---|
| `notify` | 立即，由 `after()` 触发 | 店主：新预约、提醒、取消；用户：已提交、成功、拒绝、过期、提醒、评价邀请 |
| `merchant_reminder` | 创建后 10 分钟 | 如果仍为 PENDING，再次提醒店主 |
| `expire_booking` | 创建后 `confirmTimeoutMin`（30 分钟） | 如果仍为 PENDING，改为 EXPIRED，并通知用户“换个时间” |
| `remind_user` | 开始前 1 天 / 2 小时（时间已不足时跳过） | 如果为 CONFIRMED，发送提醒，并在对话中追加通知 |
| `auto_complete` | 结束后 2 小时 | 如果为 CONFIRMED，自动改为 COMPLETED，并发送评价邀请 |

- 领取任务时使用 `UPDATE … WHERE id IN (SELECT … FOR UPDATE SKIP LOCKED)`，多实例运行也不会重复执行。
- 执行失败后按指数退避重试，最多 5 次。
- 卡在 RUNNING 超过 5 分钟的任务会被自动回收。

### 4.6 通知适配器

通知内容统一抽象为 `{event, title, detail, remark, url}`，再由适配器发送到不同通道：

- **用户**：优先发送微信模板消息；失败或没有 openid 时，改发短信。
- **店主**：同时发送模板消息、短信和企业微信群机器人通知（如已配置）。
- **记录**：每次投递都写入 `NotifyLog`。mock 模式下，可以直接在终端或数据库中查看“发出了什么”，包括商家操作链接。
- **迁移正式服务号**：只需修改 `adapters/wechat.ts` 中 `toTemplateData` 的模板映射。正式服务号只能从类目模板库选用模板。

### 4.7 身份与会话

| 环境 | 身份方式 |
|---|---|
| 微信内（`WECHAT_MODE=test/prod`） | `proxy.ts` 检测到没有会话时，进入网页授权（`snsapi_base`，静默获取 openid），然后签发 httpOnly 会话 Cookie |
| 非微信环境（演示时用 Safari 等） | 使用匿名用户 + Cookie，流程可以照常走完；通知只走短信（mock） |
| 手机号 | 只有在点击“确认预约”时才在卡片中绑定，一次绑定后以后不再询问 |

### 4.8 关键工程问题（已处理）

- **时区**：`@prisma/adapter-pg` 默认数据库会话时区是 UTC。如果数据库默认时区是 `Asia/Shanghai` 或 `PRC`，**所有时间都会偏移 8 小时**。本地开发中已经复现过这个问题。处理方式：
  - 迁移 `db_timezone_utc` 把数据库默认时区设为 UTC。
  - `/api/health` 会检查时区，不是 UTC 时返回 500。
  - 业务展示固定使用上海时间，见 `src/core/time.ts`。
- **微信缓存 HTML**：`next.config.ts` 为 HTML 统一设置 `Cache-Control: no-cache`。
- **字体**：没有使用 `next/font/google`，因为国内构建环境无法下载 Google Fonts；改用系统中文字体。
- **流式输出**：Nginx 配置中，`/api/chat` 关闭了缓冲；响应头带 `X-Accel-Buffering: no`。

---

## 5. 环境与部署三阶段

| 阶段 | 应用 | 数据库 | 定时任务 | 微信 / 短信 / 大模型 |
|---|---|---|---|---|
| 本地开发 | `npm run dev` | `npm run db:local`（内置 PG17） | `npm run cron:local` | off / mock / mock 或 dashscope |
| 演示（免费） | Vercel Hobby（`sin1`）+ 演示域名 | Neon 免费版（新加坡，运行时用 `-pooler` 地址） | cron-job.org 每分钟 + Vercel 每日兜底 | 测试号 / mock / dashscope |
| 正式（阿里云） | ECS + `docker compose`（nginx + web + cron） | RDS PostgreSQL（同 VPC） | compose 中的 cron 容器 | 服务号 / 阿里云短信 / dashscope |

迁移到生产环境时**不需要修改业务代码**，只需要修改环境变量，并执行 `prisma migrate deploy`、`pg_dump/pg_restore` 和 `ossutil sync`。

---

## 6. 已验证内容

| 项目 | 结果 |
|---|---|
| `npm run typecheck`、`npm run lint`、`npm run build` | 通过 |
| `BUILD_STANDALONE=1` 构建产物用 `node server.js` 运行 | 页面和接口正常；HTML 带 `no-cache` |
| `npm run test:scene`（6 组单元测试） | 全部通过：Zod 单一定义自动导出 JSON Schema、写操作工具被拒、用模拟“保洁”场景独立跑通核心运行时与状态机、场景注册表与任务前缀、令牌用途校验、时间解析的场景参数 |
| ESLint 分层规则 | 人为写入违规导入（核心引用场景/组件、一个场景引用另一个场景）均被 `npm run lint` 拦截 |
| `npm run smoke`（26 项端到端检查） | 全部通过：对话→确认卡→验证码→预约、落库时间、已占用时段拦截、**并发防超卖**、店主绑定与确认、签名链接拒绝、Cron 鉴权、快进完成、评价、通知投递 |
| 浏览器移动端视图 | 欢迎区、发型卡、门店卡、已选款式气泡、确认卡（含验证码）、状态通知、预约状态卡、片区卡、评价卡（打星）经卡片注册表渲染正常；历史消息回放正常 |
| Docker 镜像 | **本机没有安装 Docker，未实际构建**。standalone 产物已经单独验证；`Dockerfile` 和 compose 需要在 ECS 或装有 Docker 的机器上首次构建时验证 |

---

## 7. 上线前还需要完成（框架中已预留位置）

| # | 事项 | 位置 |
|---|---|---|
| 1 | 阿里云短信 SDK 接入（签名和模板审核通过后） | `src/core/adapters/sms.ts` → `aliyunSend` |
| 2 | 阿里云内容安全（文本审核）——**合规必需** | `src/core/adapters/moderation.ts` |
| 3 | 正式服务号：安全模式 AES 解密，以及类目模板字段映射 | `src/app/api/wechat/route.ts`、`src/core/adapters/wechat.ts` |
| 4 | 发型实拍图上传 OSS，并配置 `IMAGE_BASE_URL`（当前演示图是 Unsplash 外链，`images.unsplash.com` 在国内较慢，且 21 款发型按类别共用 5 张图，上线前必须替换） | `prisma/seed.ts` 中的 `imageKeys`、`PHOTO` |
| 5 | 评价“AI 追问”生成摘要（`Review.aiSummary`）；目前只保存原话 | `src/scenes/haircut/fallback.ts` → `interceptHaircutReview` |
| 6 | 多实例生产环境的限流改用数据库或 Redis（当前为进程内限流） | `src/core/http.ts` → `rateLimit` |
| 7 | 用户协议、隐私政策正式文本；对话记录 180 天清理任务 | — |
| 8 | 关闭 `DEMO_MODE`，并替换全部密钥 | `.env` |
