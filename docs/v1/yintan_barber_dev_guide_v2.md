# yintan-barber 源码深度解析与二次开发实战手册

> 基于仓库源码（已同步至工作区 [`/home/antigravity/yintan-barber`](file:///home/antigravity/yintan-barber)，点击文中链接可直接跳转对应文件与行号）逐行梳理。
> **文档定位**：不讲空泛概念，直接拆解**代码是怎么写的、为什么要这样写、改哪里最安全、哪里藏着坑**，帮你快速接手二次开发。

---

## 一、先建立全局心智模型：2,350 行核心代码是怎么组织的？

很多人第一次看 Agent 项目会觉得“黑盒多、不好改”。但拆开 [`yintan-barber`](file:///home/antigravity/yintan-barber) 你会发现，除去 UI 组件，**整个后端核心 + 理发业务一共只有约 2,350 行 TypeScript 代码**，结构非常克制：

```mermaid
flowchart TB
  subgraph GLUE["外壳与路由胶水层 src/app + src/components"]
    UI1["页面1 ChatApp.tsx：用户对话 · 店主审批 · 服务评价"]
    UI2["页面2 @overlay/(.)gallery：拦截路由全屏发型图库"]
    API["API Routes：鉴权 + 参数解析 + 转调下层"]
  end

  subgraph PLUGIN["业务场景插件层 src/scenes/haircut（约 1,450 行）"]
    SC_CARD["cards.ts：8种业务卡片 + 动作Schema + 槽位类型"]
    SC_AG["prompt.ts · tools.ts · fallback.ts：提示词 · 7个工具 · 规则兜底"]
    SC_DOM["workflow.ts · domain/*：状态规则 · 余量计算 · 提案令牌 · 通知文案"]
    SC_UI["ui/*：场景专属卡片 React 组件"]
  end

  subgraph KERNEL["场景无关内核层 src/core（约 900 行）"]
    C_AG["agent/*：对话管线 · LLM工具循环 · Zod转Schema · 中文时间解析"]
    C_WF["workflow.ts：通用行锁状态机引擎"]
    C_JOB["jobs.ts：PostgreSQL SKIP LOCKED 异步任务队列"]
    C_INF["tokens.ts · phone.ts · session.ts · adapters/*"]
  end

  DB[("PostgreSQL 17：GIST排他约束 + UTC时区")]

  UI2 -->|"选中款式回传"| UI1
  UI1 <--> API
  API --> PLUGIN
  UI1 --> SC_UI
  PLUGIN --> KERNEL
  KERNEL --> DB
```

### 1.1 支撑全系统的“四大工程铁律”（代码级硬约束）

这个项目最值得学习的地方，是它**没有把安全性和可靠性寄托在 Prompt（提示词）上**，而是用编译器、ESLint 和数据库锁死了四条边界：

| 铁律 | 解决什么痛点 | 代码里是怎么强制锁死的？ |
|---|---|---|
| **1. AI 零写库权限** | 防止大模型幻觉乱下单、乱取消、乱承诺价格 | [`tool.ts`](file:///home/antigravity/yintan-barber/src/core/agent/tool.ts#L15-L50) 中 `ALLOWED_KINDS` 只允许 `"read"` 和 `"propose"`；写成其他类型在应用启动执行 [`defineScene`](file:///home/antigravity/yintan-barber/src/core/scene.ts#L60-L71) 时直接抛异常崩溃。 |
| **2. 提案令牌防篡改** | 防止前端或中间人篡改价格、服务项目、预约时间 | AI 调 `prepareBooking` 只签发 10 分钟有效的 `HS256` 签名令牌（[`proposeBooking`](file:///home/antigravity/yintan-barber/src/scenes/haircut/domain/booking.ts#L34-L82)）；真正落库的 [`createBooking`](file:///home/antigravity/yintan-barber/src/scenes/haircut/domain/booking.ts#L97-L166) **只解签令牌取参数**，不信前端传任何金额或时间。 |
| **3. 单向分层与跨场景隔离** | 防止核心层混入理发逻辑，或未来保洁场景直接引用理发内部文件 | [`eslint.config.mjs`](file:///home/antigravity/yintan-barber/eslint.config.mjs#L6-L51) 动态扫描 `src/scenes/*` 自动生成 `no-restricted-imports` 规则；违背分层时 `npm run lint` 直接报错。 |
| **4. 数据库兜底并发与事务发件箱** | 防止两人同抢一时段撞单，或“单下了但通知丢了” | [`Booking`](file:///home/antigravity/yintan-barber/prisma/migrations/20260412000000_init/migration.sql) 表建有 `EXCLUDE USING gist` 时间段排他约束；状态流转用 `SELECT ... FOR UPDATE` 行锁；所有异步通知任务在同一数据库事务内写入 `Job` 表。 |

### 1.2 推荐的 60 分钟源码精读路线（按顺序读这 8 个文件）

初次接手不要按字母顺序翻目录，按下面顺序读，1 小时即可全部贯通：

1. **看契约**：[`src/core/scene.ts`](file:///home/antigravity/yintan-barber/src/core/scene.ts)（71 行）—— 看懂一个“业务场景插件”必须实现哪几个函数。
2. **看卡片与槽位**：[`src/scenes/haircut/cards.ts`](file:///home/antigravity/yintan-barber/src/scenes/haircut/cards.ts)（151 行）—— 看懂理发场景有哪些卡片、哪些按钮动作、对话草稿存什么。
3. **看对话总管线**：[`src/core/agent/chat.ts`](file:///home/antigravity/yintan-barber/src/core/agent/chat.ts)（74 行）+ [`runner.ts`](file:///home/antigravity/yintan-barber/src/core/agent/runner.ts)（140 行）—— 看懂一轮聊天怎么限流、走哪个通道、怎么流式吐出 NDJSON。
4. **看 AI 工具箱**：[`src/scenes/haircut/tools.ts`](file:///home/antigravity/yintan-barber/src/scenes/haircut/tools.ts)（181 行）—— 看懂 AI 拥有的全部 7 个工具。
5. **看规则兜底**：[`src/scenes/haircut/fallback.ts`](file:///home/antigravity/yintan-barber/src/scenes/haircut/fallback.ts)（234 行）—— 看懂不调大模型时，按钮动作和自然语言怎么处理。
6. **看下单与状态机**：[`src/scenes/haircut/domain/booking.ts`](file:///home/antigravity/yintan-barber/src/scenes/haircut/domain/booking.ts)（191 行）+ [`haircut/workflow.ts`](file:///home/antigravity/yintan-barber/src/scenes/haircut/workflow.ts)（204 行）—— 看懂确认下单、防撞单、状态流转与通知触发。
7. **看异步队列**：[`src/core/jobs.ts`](file:///home/antigravity/yintan-barber/src/core/jobs.ts)（80 行）—— 看懂延时催单、超时取消、到店提醒怎么调度。
8. **看前端主控**：[`src/components/chat/ChatApp.tsx`](file:///home/antigravity/yintan-barber/src/components/chat/ChatApp.tsx)（320 行）—— 看懂单页面如何切换用户/商家/评价模式并实时刷出通知。

---

## 二、顺着两条主干调用链读透源码

整个系统的运行逻辑可以完全归纳为两条主干链路：**链路 A（对话与卡片流）**负责把用户意图变成“预约确认卡”；**链路 B（确定性交易与异步任务流）**负责把点击确认变成“真实订单 + 双向通知闭环”。

### 2.1 链路 A：对话与富媒体卡片流（Chat & Card Pipeline）

```mermaid
sequenceDiagram
  participant FE as 前端 ChatApp.tsx
  participant API as POST /api/chat
  participant CHAT as core/agent/chat.ts
  participant RUN as core/agent/runner.ts
  participant SCENE as scenes/haircut

  FE->>API: 发送 {action} 或 {text}
  API->>CHAT: handleChatTurn(haircutScene, user, input)
  CHAT->>CHAT: 限流(20次/分) + 敏感词检查 + Zod校验action
  CHAT->>CHAT: 先写入用户侧 Message（action 也会转成可见气泡）
  CHAT->>SCENE: loadContext(user, conv.slots)

  alt 传入的是结构化 action（点按钮/选发型/选时段）
    CHAT->>RUN: runSceneAction（确定性快车道，0 Token）
    RUN->>SCENE: runHaircutAction(ctx, action, out)
  else 传入的是自由文本 text
    CHAT->>RUN: runSceneText
    RUN->>SCENE: interceptHaircutReview（若刚打完星，直接收作文字评价）
    alt LLM_MODE=dashscope 且未超时(20s)
      RUN->>RUN: runSceneLLM（最多多轮 Function Calling 循环）
      RUN->>SCENE: tool.execute(ctx, args) 产出 result + cards
    else LLM_MODE=mock 或大模型报错/超时
      RUN->>SCENE: runHaircutFallback（正则 + 中文日期时间解析）
    end
  end

  RUN-->>FE: 实时推送 NDJSON 流（text / card / suggest）
  CHAT->>CHAT: saveSlots(草稿槽位) + 保存 assistant Message
  CHAT-->>FE: 推送 {"t":"done","id":"..."}
```

阅读这段源码时，重点留意 **4 个非常实用的工程巧思**：

> [!TIP]
> **巧思 1：为什么点击卡片也要调 `userMessageForAction` 存一条用户消息？**
> 见 [`chat.ts`](file:///home/antigravity/yintan-barber/src/core/agent/chat.ts#L40-L45) 与 [`haircut/index.ts`](file:///home/antigravity/yintan-barber/src/scenes/haircut/index.ts#L34-L47)。用户在界面上点选某款发型或某个时间槽时，后端不仅执行动作，还会自动生成一条用户侧气泡（如 `picked_style` 小卡片或 `"选择 明天 15:00 · 1人"`）存入 `Message` 表。这样一来：**① 用户刷新网页时聊天上下文完整可回放；② 下一轮切换到大模型自由聊天时，大模型看历史记录就能知道用户刚刚点了什么。**

> [!TIP]
> **巧思 2：`stripNullishFields` 专门治大模型的“传 null 毛病”**
> 见 [`tool.ts`](file:///home/antigravity/yintan-barber/src/core/agent/tool.ts#L28-L35)。很多兼容 OpenAI Function Calling 的大模型在遇到可选参数（如 `gender?: "male" | "female"`）时，喜欢传 `{"gender": null}` 而不是省略字段，直接用 Zod `.optional()` 解析会报错。`defineTool` 在校验前统一剥离 `null / undefined`，既保留了强校验，又大幅降低了工具调用失败率。

> [!TIP]
> **巧思 3：卡片数据的“双视图隔离”（前端拿全量，模型拿摘要）**
> 见 [`runner.ts`](file:///home/antigravity/yintan-barber/src/core/agent/runner.ts#L34-L40) 与 [`formatHaircutCardNote`](file:///home/antigravity/yintan-barber/src/scenes/haircut/cards.ts#L131-L149)。工具查出 6 款发型时，完整的图片 URL、价格、时长直接通过 `out.apply(o)` 推给前端渲染轮播卡；而喂给大模型的历史上下文只是一句 `[展示发型：清爽寸头(st_1)、纹理烫(st_2)]`。既节省大量 Token，又让模型能准确引用 `styleId`，还不可能编造价格。

> [!TIP]
> **巧思 4：图库页为什么用 `@overlay/(.)gallery` 拦截路由？**
> 见 [`src/app/@overlay/(.)gallery/page.tsx`](file:///home/antigravity/yintan-barber/src/app/@overlay/(.)gallery/page.tsx) 与 [`pick.ts`](file:///home/antigravity/yintan-barber/src/components/pick.ts)。在微信内置浏览器里，如果普通跳转到 `/gallery` 再点返回，很容易触发页面重新加载或丢失滚动位置。使用 Next.js App Router 拦截路由后，从对话页点“查看全部”实际上是在对话页上方盖了一层全屏浮层，微信左滑返回只是关闭浮层；选中款式时写 `sessionStorage` 并派发 `yb:pick` 自定义事件，底层 [`ChatApp.tsx`](file:///home/antigravity/yintan-barber/src/components/chat/ChatApp.tsx#L192-L202) 立即捕获并送入对话流。如果用户直接刷新打开 `/gallery`，则会落到 [`src/app/gallery/page.tsx`](file:///home/antigravity/yintan-barber/src/app/gallery/page.tsx) 独立页，选款后跳回 `/` 同样通过 `sessionStorage` 衔接。

---

### 2.2 链路 B：确定性交易、状态机与“无 WebSocket 实时推送”闭环

当用户在 `booking_confirm` 卡片上点击【确认预约】后，后续流程**完全脱离大模型**，进入纯确定性代码链路：

```mermaid
flowchart TD
  CLICK["用户点【确认预约】 POST /api/bookings"] --> TX1["createBooking 事务"]
  TX1 --> V1["1. 校验 idempotencyKey 幂等"]
  V1 --> V2["2. 解签 Proposal 令牌（校验 uid 与 10分钟有效期）"]
  V2 --> V3["3. 首次预约校验短信验证码并绑手机"]
  V3 --> V4["4. 挑空闲理发师 + INSERT Booking（GIST排他约束防并发撞单）"]
  V4 --> V5["5. 同事务入队4个Job：notify店主/用户 · 10m催单 · 30m超时过期"]
  V5 --> E1["对话追加 notice + booking_status + area 卡片"]
  V5 --> AFTER1["Next.js after() 响应后立即跑 runDueJobs()"]

  AFTER1 --> NOTIFY["notifier 发微信模板消息/短信/企微机器人（带签名链接 /?m=id&t=sig）"]
  NOTIFY --> MER["店主点开链接进入 MerchantPanel 点【确认】"]
  MER --> ACT["POST /api/bookings/[id]/action"]
  ACT --> WFT["runWorkflowTransition 五步原子状态机"]
  WFT --> EFF["事务内 effects：入队 user_confirmed + 1d/2h提醒 + +2h自动完成，并往用户对话插入绿色确认通知"]
  EFF --> POLL["用户端 ChatApp 每15s或切回前台时拉取 ?after=lastId 自动弹出确认通知"]
```

这段链路里也有 **4 个非常关键的实现细节**，二次开发改状态或通知时一定要清楚：

1. **验证码防爆破为什么混用了 `tx` 和根 `db`？**
   打开 [`src/core/phone.ts`](file:///home/antigravity/yintan-barber/src/core/phone.ts#L28-L37) 看第 33 行：当用户输错短信验证码时，代码写的是 `await db.smsCode.update(... attempts: { increment: 1 })`，然后紧接着 `throw fail(400, "code_wrong")`。注意这里**故意不用事务客户端 `tx`**！因为一旦抛错，`createBooking` 的外层事务 `tx` 会回滚——如果用 `tx` 记错误次数，回滚后 `attempts` 永远是 0，攻击者就能无限次暴力穷举 6 位验证码。用根连接 `db` 独立提交错误计数，5 次错即锁死，非常严谨。
2. **通用状态机 `runWorkflowTransition` 的五步原子模板**：
   打开 [`src/core/workflow.ts`](file:///home/antigravity/yintan-barber/src/core/workflow.ts#L28-L62)，任何场景的订单流转都严格按以下 5 步执行：
   - **Step 1**：检查 `actor`（`user` / `merchant` / `system`）是否在 `rules[action].actors` 白名单内（否则 403）；
   - **Step 2**：开启事务，执行 `SELECT * FROM "Booking" WHERE id = $1 FOR UPDATE` 加行级悲观锁（见 [`booking.ts`](file:///home/antigravity/yintan-barber/src/scenes/haircut/domain/booking.ts#L175-L180)），防止店主点“确认”的同时用户点“取消”产生竞态；
   - **Step 3**：检查当前 `status` 是否允许转换（否则 409），并执行场景自定义的 `guard`（如距开场不足 2 小时禁止在线取消）；
   - **Step 4**：更新主表状态并写入 `BookingEvent` 审计流水；
   - **Step 5**：在同一个事务里执行 `effects`（取消旧定时任务、入队新任务、往用户聊天记录写入通知卡片）。
3. **不用 WebSocket，用户聊天界面怎么实时收到“店家已确认”？**
   秘密在 [`haircut/workflow.ts`](file:///home/antigravity/yintan-barber/src/scenes/haircut/workflow.ts#L59-L60) 的 `appendEventForUser` 与 [`ChatApp.tsx`](file:///home/antigravity/yintan-barber/src/components/chat/ChatApp.tsx#L63-L99)：后端状态变化时，直接往该用户的 `Message` 表插入一条 `role: "event"` 的通知卡片消息；前端在页面可见时每 15 秒（以及每次从微信通知切回网页触发 `visibilitychange` 时）请求 `/api/chat/history?after=<lastId>`，增量拉取新消息滑入底部，并自动刷新顶栏的“进行中预约状态条”。在 Serverless（Vercel）和单机容器下都极其稳定，零长连接维护成本。
4. **即时响应 `after()` + 定时 `cron` 双保险**：
   创建预约或店主操作接口返回前，都会调用 Next.js 的 [`after(() => runDueJobs())`](file:///home/antigravity/yintan-barber/src/app/api/bookings/[id]/action/route.ts#L33)，在 HTTP 响应发给前端后立刻异步消费刚入队的 `notify` 任务，因此通知是**秒级发出**的；只有失败重试、10 分钟催单、30 分钟超时、到店提醒等延时任务才由每分钟一次的 `/api/cron/tick` 触发。

---

## 三、二次开发前必看：源码里的 3 个真实“暗礁”与修复指南

在动手加功能前，这 3 个从源码中定位出的真实问题能帮你避开大坑：

### 暗礁 1（P0 级）：如果接入第 2 家店，当前代码存在“跨店越权与串店落库”漏洞

目前种子数据只有 1 家店，跑起来完全正常；但如果你要扩成银滩多理发店入驻，**有两处硬编码了 `getShop()`（永远返回第一家店）必须先改**：

- **漏洞点 A（商家鉴权认错店主）**：打开 [`src/scenes/haircut/domain/merchant.ts`](file:///home/antigravity/yintan-barber/src/scenes/haircut/domain/merchant.ts#L17-L23)：
  ```ts
  export async function merchantAccess(bookingId: string | null, token: string | null | undefined) {
    // ⚠️ 问题：这里永远查默认第一家店，没查 bookingId 实际归属哪家店！
    // 结果：第一家店的店主登录态下，能对第二家店的 bookingId 通过 owner 校验！
    const [shop, user] = await Promise.all([getShop(), getSessionUser()]);
  ```
- **漏洞点 B（下单落库忽略提案令牌里的店铺 ID）**：打开 [`src/scenes/haircut/domain/booking.ts`](file:///home/antigravity/yintan-barber/src/scenes/haircut/domain/booking.ts#L104-L115)：
  ```ts
  const p = await verifyProposal(input.token); // p 里面明明签发了 p.shopId！
  ...
  const shop = await getShop(); // ⚠️ 问题：这里又去查了默认第一家店，没用 p.shopId！
  ```

> [!IMPORTANT]
> **修复方法非常直接（不到 15 行代码）**：
> 1. 在 `merchantAccess` 中：当 `bookingId` 存在时，改为通过 `db.booking.findUnique({ where: { id: bookingId }, include: { shop: true } })` 取出订单真实所属的 `booking.shop` 再调 `isShopOwner(booking.shop, user)`；
> 2. 在 `createBooking` 中：将 `const shop = await getShop()` 改为 `const shop = await db.shop.findUniqueOrThrow({ where: { id: p.shopId } })`，并校验 `service.shopId === shop.id`。

---

### 暗礁 2：外壳层与理发场景的“残余耦合点”（做第 2 场景前要知道）

虽然 `src/core` 已经 100% 与理发解耦（[`scripts/scene.test.ts`](file:///home/antigravity/yintan-barber/scripts/scene.test.ts#L82-L176) 已用模拟的 `cleaning` 保洁场景验证通过），但**顶层页面和业务路由目前还是按理发单场景写的**，耦合集中在以下位置：

| 耦合位置 | 具体表现 | 二次开发建议 |
|---|---|---|
| [`ChatApp.tsx`](file:///home/antigravity/yintan-barber/src/components/chat/ChatApp.tsx#L10-L18) | 直接引用了理发的 `StatusPill`、快捷词写死了 `"精选发型"` 等、顶栏图标固定是剪刀 `<Scissors />` | 只改理发业务可忽略；若要做保洁/维修同页切换，需把欢迎信息、顶栏配置、默认快捷词抽进 `Scene` 的前端元数据。 |
| [`components/cards/types.ts`](file:///home/antigravity/yintan-barber/src/components/cards/types.ts) | `CardHandlers` 包含 `onPick(style)`、`onPickSlot`、`openGallery` 等理发专属回调 | 多场景时统一收敛为 `onAction(action: SceneAction)`，彻底消除专属回调。 |
| `/api/session` · `/api/bookings/*` · `/api/styles` | 直接调用 `scenes/haircut/domain/*` | 若短期只上第 2 个场景（如保洁），最快做法是新建 `/cleaning` 页面 + `/api/cleaning-orders/*`，共用 `/api/chat`（传 `scene: "cleaning"`）和 `/api/cron/tick`！不必一开始过度重构外壳。 |

---

### 暗礁 3：从演示环境切到正式生产环境的 4 个必查项

1. **数据库时区铁律**：`@prisma/adapter-pg` 要求 PostgreSQL 会话默认时区必须是 `UTC`（迁移 [`20260412120000_db_timezone_utc`](file:///home/antigravity/yintan-barber/prisma/migrations/20260412120000_db_timezone_utc/migration.sql) 已执行 `ALTER DATABASE ... SET timezone TO 'UTC'`）。切阿里云 RDS 后务必访问 `/api/health` 确认返回 `200`（若时区为 `PRC` 或 `Asia/Shanghai`，`/api/health` 会主动报 `500`，否则所有预约时间会偏移 8 小时）。
2. **关闭 `DEMO_MODE` 并更换三个密钥**：`.env` 中 `DEMO_MODE="true"` 时，任何人只要拿到带签名的商家 URL 就能点击确认/拒绝，且开放了 [`/api/demo/fastforward`](file:///home/antigravity/yintan-barber/src/app/api/demo/fastforward/route.ts) 快进接口。正式上线必须设为 `"false"`，并更换 `SESSION_SECRET`、`TOKEN_SECRET`、`CRON_SECRET`。
3. **进程内限流器边界**：[`src/core/http.ts`](file:///home/antigravity/yintan-barber/src/core/http.ts) 中的 `rateLimit` 用的是 Node 进程内存 `Map`。单台阿里云 ECS Docker 部署完全够用；若后续扩成多实例集群，需替换为 Redis 或 PG 表计数。
4. **补齐两个 TODO 占位函数**：[`sms.ts`](file:///home/antigravity/yintan-barber/src/core/adapters/sms.ts#L25-L32) 的 `aliyunSend` 与 [`moderation.ts`](file:///home/antigravity/yintan-barber/src/core/adapters/moderation.ts) 目前是占位逻辑。

---

## 四、手把手实战 Cookbook：4 个最常用二次开发配方

### 配方 1：给理发场景新增一个 AI 工具 + 新卡片（5 步闭环）

假设你想让用户问“你们店有哪些理发师？”时，AI 查询数据库并在对话里弹出一张**理发师介绍卡 `stylists`**。按这 5 步改，TypeScript 编译器会全程帮你查漏补缺：

1. **定义卡片类型與摘要**（[`src/scenes/haircut/cards.ts`](file:///home/antigravity/yintan-barber/src/scenes/haircut/cards.ts#L62-L90)）：
   在 `HaircutCard` 联合类型中加上 `| { type: "stylists"; items: StylistOption[] }`，并在 `formatHaircutCardNote` 的 `switch` 中补一行摘要。*(此时执行 `npm run typecheck`，编译器会立刻提示你 `haircut/ui/CardView.tsx` 缺少 `stylists` 渲染器！)*
2. **写卡片 UI 组件并注册**（[`src/scenes/haircut/ui/CardView.tsx`](file:///home/antigravity/yintan-barber/src/scenes/haircut/ui/CardView.tsx#L11-L20)）：
   写一个 React 组件，挂载到 `renderers: CardRendererMap<HaircutCard>` 的 `stylists` 键下。
3. **写只读工具**（[`src/scenes/haircut/tools.ts`](file:///home/antigravity/yintan-barber/src/scenes/haircut/tools.ts)）：
   ```ts
   export const listStylistsTool = defineTool({
     name: "listStylists",
     description: "查询店内理发师列表与擅长方向（用户问哪位师傅剪、有几个理发师时调用）",
     kind: "read", // 必须是 read 或 propose
     schema: z.object({}),
     async run(ctx: HaircutCtx): Promise<{ result: unknown; cards: Card[] }> {
       const rows = await db.stylist.findMany({ where: { shopId: ctx.shop.id, active: true } });
       const items = rows.map((s) => ({ id: s.id, name: s.name, role: s.title ?? undefined }));
       return {
         result: items.map((i) => i.name).join("、"),
         cards: [{ type: "stylists", items }],
       };
     },
   });
   ```
   然后把它加进同文件底部的 `haircutTools` 数组。Zod 会自动把它导出为大模型 Function Calling JSON Schema。
4. **补一句系统提示词与规则兜底**：
   - 在 [`prompt.ts`](file:///home/antigravity/yintan-barber/src/scenes/haircut/prompt.ts#L26) 补半句：“问理发师调用 `listStylists`”；
   - 在 [`fallback.ts`](file:///home/antigravity/yintan-barber/src/scenes/haircut/fallback.ts#L165) 的 `runHaircutFallback` 加一条 `/师傅|理发师/.test(text)` 分支调用 `invoke(listStylistsTool, ctx, out)`，保证 `LLM_MODE=mock` 下也能测。
5. **跑单测验证**：运行 `npm run typecheck && npm run lint`（注意 [`scripts/scene.test.ts`](file:///home/antigravity/yintan-barber/scripts/scene.test.ts#L12) 断言了工具数量 `defs.length === 7`，同步改成 `8` 即可）。

---

### 配方 2：调整业务规则（时间、人数、取消限制、话术）

日常运营最常改的参数都在固定位置，不需要翻全局：

- **修改提前多久禁止在线取消**：改 [`haircut/workflow.ts`](file:///home/antigravity/yintan-barber/src/scenes/haircut/workflow.ts#L12) 的 `CANCEL_CUTOFF_MIN = 120`（单位：分钟）。
- **修改最多可提前几天预约 / 最少提前几分钟约**：改同文件第 13–14 行的 `BOOKING_WINDOW_DAYS = 14`、`LEAD_MINUTES = 30`。
- **修改同一用户最多同时保留几单**：改同文件第 10 行的 `MAX_ACTIVE_BOOKINGS = 2`。
- **修改店家多久不确认自动过期**：改数据库 `Shop.confirmTimeoutMin` 字段（默认 30 分钟，种子数据在 [`prisma/seed.ts`](file:///home/antigravity/yintan-barber/prisma/seed.ts)）。
- **修改“3点”默认推断为下午 15:00 的规则**：改 [`haircut/fallback.ts`](file:///home/antigravity/yintan-barber/src/scenes/haircut/fallback.ts#L27) 的 `HAIRCUT_TIME_OPTIONS = { ambiguousPm: { from: 1, to: 8 } }`（表示 1 点~8 点未说明上下午时默认按下午算）。
- **修改银滩居住片区选项**：改 [`haircut/workflow.ts`](file:///home/antigravity/yintan-barber/src/scenes/haircut/workflow.ts#L9) 的 `AREA_OPTIONS`。

---

### 配方 3：接入真实阿里云短信与正式服务号模板

1. **接阿里云短信**：打开 [`src/core/adapters/sms.ts`](file:///home/antigravity/yintan-barber/src/core/adapters/sms.ts#L25-L32)，安装 `@alicloud/dysmsapi20170525`，把 `aliyunSend(phone, templateCode, params)` 里的 `throw` 替换为 SDK 的 `sendSmsWithOptions` 调用即可，上层验证码限频、哈希存储、通知降级逻辑完全不用动。
2. **接正式微信服务号模板消息**：测试号用的是自由文本 `{{first.DATA}}` 格式，而正式服务号必须从微信后台“类目模板库”选用固定字段模板（如 `thing1`、`time2`、`character_string3`）。只需打开 [`src/core/adapters/wechat.ts`](file:///home/antigravity/yintan-barber/src/core/adapters/wechat.ts) 修改 `toTemplateData` 映射函数，业务层 [`buildHaircutNotification`](file:///home/antigravity/yintan-barber/src/scenes/haircut/workflow.ts#L122-L199) 保持不变。

---

### 配方 4：以最小代价扩展第 2 个业务场景（如 `cleaning` 上门保洁）

仓库其实已经在 [`scripts/scene.test.ts`](file:///home/antigravity/yintan-barber/scripts/scene.test.ts#L82-L143) 里给你写好了一个 60 行的最小可运行 `cleaningScene` 样板！正式开发第 2 个场景时，按下面清单一气呵成：

```mermaid
flowchart LR
  A["1. 新建 src/scenes/cleaning/*"] --> B["2. 三处注册表各加 1 行"]
  B --> C["3. schema.prisma 加业务表并 migrate"]
  C --> D["4. 对话请求带 scene: 'cleaning'"]
```

- **Step 1**：仿照 `src/scenes/haircut/` 建立 `src/scenes/cleaning/`（`cards.ts`、`prompt.ts`、`tools.ts`、`fallback.ts`、`workflow.ts`、`ui/CardView.tsx`、`index.ts`）。注意 ESLint 会自动保护你的 `cleaning` 目录不误引 `haircut` 内部代码。
- **Step 2**：在三个注册表各加一行：
  - 服务端场景与任务汇总：[`src/scenes/index.ts`](file:///home/antigravity/yintan-barber/src/scenes/index.ts#L20) 的 `entries` 加入 `entry(cleaningScene)`（它的异步任务会自动带上 `cleaning.*` 前缀，和 `haircut.*` 共享同一个 `/api/cron/tick` 调度器！）；
  - 全局卡片联合类型：[`src/scenes/cards.ts`](file:///home/antigravity/yintan-barber/src/scenes/cards.ts) 并入 `CleaningCard`；
  - 前端卡片渲染表：[`src/scenes/ui.ts`](file:///home/antigravity/yintan-barber/src/scenes/ui.ts#L17) `merge(haircutCardRenderers, cleaningCardRenderers)`（卡片 `type` 命名注意不要与理发重名，否则启动会主动报错提醒）。
- **Step 3**：在 [`prisma/schema.prisma`](file:///home/antigravity/yintan-barber/prisma/schema.prisma) 的场景段新增保洁订单表，运行 `npm run db:migrate`。
- **Step 4**：前端调用 `/api/chat` 与 `/api/chat/history?scene=cleaning` 传入 `scene: "cleaning"`，对话记录与 `slots` 草稿会自动按 `(userId, "cleaning")` 独立隔离存储。

---

## 五、本地零依赖联调秘籍与提交前验收清单

### 5.1 不配任何云账号，如何在本地完整走通“用户→店主→提醒→评价”全闭环？

1. **启动三件套**：
   ```bash
   cp .env.example .env       # 默认就是 LLM_MODE=mock, SMS_MODE=mock, WECHAT_MODE=off, DEMO_MODE=true
   npm run db:local           # 终端 1：启动内置 PostgreSQL 17（无需装 Docker）
   npm run db:migrate && npm run db:seed
   npm run dev                # 终端 2：启动 Next.js
   npm run cron:local         # 终端 3（可选）：每分钟轮询延时任务
   ```
2. **模拟用户选款与绑定手机**：
   在页面点选发型 → 选时段 → 弹出确认卡要求填手机号时，随便填一个 `13800138000` 点获取验证码，**`SMS_MODE=mock` 下固定验证码永远是 `123456`**（见 [`sms.ts`](file:///home/antigravity/yintan-barber/src/core/adapters/sms.ts#L4)）。
3. **模拟店主一键确认**：
   用户提交预约后，看 `npm run dev` 的终端输出（或查数据库 `NotifyLog` 表），会打印出类似 `http://localhost:3000/?m=<bookingId>&t=<token>` 的商家确认链接。在浏览器新标签页打开它，直接进入 `MerchantPanel`，点击【确认预约】——切回原标签页，你会看到对话流自动弹出绿色的 `✅ 店家已确认` 通知卡！
4. **用演示“快进”按钮免等待测试延时节点**：
   因为 `DEMO_MODE=true`，在商家操作页底部会出现演示专用的快进按钮（调用 [`/api/demo/fastforward`](file:///home/antigravity/yintan-barber/src/app/api/demo/fastforward/route.ts)），不用苦等 30 分钟或 2 小时，一键即可触发：
   - `expire`：测试 30 分钟店主未接单自动过期；
   - `remind`：测试到店前 2 小时提醒；
   - `complete`：测试服务完成自动下发 `review` 打星卡 → 用户点星星后随便发一句话（触发 [`interceptHaircutReview`](file:///home/antigravity/yintan-barber/src/scenes/haircut/fallback.ts#L31-L40) 前置拦截器写入评价感受）。

### 5.2 每次改完代码必跑的 5 条验收命令

```bash
npm run typecheck    # 1. 生成路由类型 + TS 全量检查（卡片漏渲染器、参数不匹配立刻现形）
npm run lint         # 2. 检查 ESLint 规范 + core/scenes 分层隔离红线
npm run test:scene   # 3. 毫秒级跑完 6 组核心单测（工具Schema、禁写守卫、模拟保洁场景、令牌隔离、时间解析）
npm run build        # 4. 验证生产打包无客户端误引服务端模块问题
npm run smoke        # 5. （需先跑着 db:local 和 dev）26 项端到端冒烟，含双用户并发抢同一时段防撞单验证
```
