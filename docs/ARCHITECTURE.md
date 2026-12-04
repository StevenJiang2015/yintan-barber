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
  subgraph CORE["src/lib"]
    AG["agent：规则引擎 / 通义千问 + 只读工具"]
    WF["booking：状态机 · 可用时段 · 提案令牌"]
    JOB["jobs：Job 表 + SKIP LOCKED"]
    AD["adapters：wechat · sms · notifier · moderation"]
  end
  DB[("PostgreSQL<br/>本地内置 / Neon / RDS")]
  LLM["阿里云百炼 qwen-plus"]
  OSS["OSS（发型图）"]

  M --> P1
  P1 <--> CHAT --> AG --> WF
  P1 --> BIZ --> WF --> JOB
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

## 3. 目录结构

```
src/
├── app/
│   ├── page.tsx                      页面1（Suspense 外壳 → ChatApp）
│   ├── gallery/page.tsx              页面2：直接打开或分享时的完整页
│   ├── @overlay/(.)gallery/page.tsx  页面2：从对话进入时的全屏层（拦截路由）
│   ├── @overlay/default.tsx
│   └── api/
│       ├── session/                  启动数据（匿名用户、店铺、进行中的预约）
│       ├── chat/  chat/history/      Agent 流式对话 / 历史与新消息轮询
│       ├── styles/                   图库数据
│       ├── sms/send/                 验证码
│       ├── bookings/                 创建预约（只接受签名提案令牌）
│       ├── bookings/[id]/            详情（用户或商家视图）/ PATCH 片区
│       ├── bookings/[id]/action/     confirm|reject|complete|no_show|cancel
│       ├── bookings/[id]/review/     星级评价
│       ├── merchant/bind|bookings/   店主绑定 / 工作台列表
│       ├── cron/tick/                定时任务入口
│       ├── demo/fastforward/         演示快进（仅 DEMO_MODE）
│       ├── auth/wx/login|callback/   微信网页授权（snsapi_base）
│       ├── wechat/                   公众号服务器回调（关注、消息 → 引导链接）
│       ├── placeholder/              内置 SVG 占位图
│       └── health/                   健康检查（数据库 + UTC 时区）
├── proxy.ts                          微信内首次访问 → 网页授权
├── components/  chat/ cards/ gallery/ merchant/
├── lib/
│   ├── agent/      tools.ts（只读工具 + 卡片）、runner.ts（确定性通道 / 规则引擎 / LLM）、parse.ts
│   ├── booking/    service.ts（提案·创建·状态机·验证码）、availability.ts、notify.ts、handlers.ts、view.ts
│   ├── adapters/   wechat.ts、sms.ts、notifier.ts、moderation.ts
│   ├── jobs.ts  conversation.ts  session.ts  tokens.ts  time.ts  cards.ts  env.ts ...
└── generated/prisma/                 Prisma Client（生成，不入库）
prisma/   schema.prisma、migrations/、seed.ts
scripts/  db-local.mjs、cron-local.mjs、merchant-link.ts、smoke.mjs
deploy/   nginx/default.conf
Dockerfile  docker-compose.yml  vercel.json
```

如果以后扩展到租房、保洁、维修等场景，**卡片协议、Agent 运行器、状态机模式、Job 表和通知适配器**都可以复用。主要需要新增的是场景对应的 `tools`、`cards` 和 `booking` 规则。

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

- **确定性通道**：欢迎区 3 个按钮、卡片点击和轮播点选都**不调用大模型**。这样响应更快、不产生模型费用，而且 AI 故障时用户仍然可以完成预约。
- **降级**：`LLM_MODE=dashscope` 时，如果调用失败或超时（20 秒），自动切换到规则引擎，并提示“已切换为快捷模式”。
- **规则引擎（`LLM_MODE=mock`）**：没有 API Key 时，也能完整跑通演示。它能理解“明天下午3点两个人”“下周六三点半”“12月9号 15:00”“给老伴看看短发”等表达。

### 4.2 卡片协议（前后端共享 `src/lib/cards.ts`）

`/api/chat` 返回 **NDJSON** 流，每行一条事件：

```json
{"t":"text","d":"给你挑了几款👇"}
{"t":"card","d":{"type":"styles","items":[...],"total":21}}
{"t":"suggest","d":["我要预约","查看全部发型"]}
{"t":"done","id":"<消息ID>"}
```

共有 8 种卡片：`styles`、`picked_style`、`shop`、`booking_confirm`、`notice`、`booking_status`、`review`、`area`。

卡片数据**由工具从数据库生成**，大模型拿到的只是精简后的结果文本。

### 4.3 预约状态机（`src/lib/booking/service.ts`）

```
PENDING ──confirm(店家)──► CONFIRMED ──complete(店家/系统 +2h)──► COMPLETED → 评价
   ├─reject(店家)──► REJECTED            ├─no_show(店家)──► NO_SHOW
   ├─expire(系统 30min)──► EXPIRED       └─cancel(用户, 开始前≥2h)──► CANCELLED
   └─cancel(用户)──► CANCELLED
```

`transition()` 在同一个事务中完成以下操作：

1. 使用 `SELECT … FOR UPDATE` 加行锁。
2. 校验当前状态和执行者是否允许转换。
3. 更新预约状态。
4. 写入 `BookingEvent`。
5. 处理副作用：写入或作废 Job，并在用户对话中追加通知。

**所有状态变化都只能通过这个函数完成。**

### 4.4 防超卖：数据库层强制保证

```sql
ALTER TABLE "Booking" ADD CONSTRAINT "booking_no_overlap"
  EXCLUDE USING gist ("stylistId" WITH =, tstzrange("startAt","endAt",'[)') WITH &&)
  WHERE ("status" IN ('PENDING','CONFIRMED'));
```

应用层会先挑选空闲理发师；如果并发请求同时提交，再由数据库约束兜底，冲突时返回 `409 slot_taken`。冒烟测试已验证：**两个用户同时提交同一时段，只有一个成功。**

**MVP 简化**：一次预约占用 1 位理发师，时长 = 项目时长 × 人数。首期为 1 位默认理发师；增加理发师只需在 `Stylist` 表中插入数据，可约容量会自动增加。

### 4.5 可移植的异步任务（`src/lib/jobs.ts`）

| 任务 | 时机 | 处理（执行前会重新读取状态，保证幂等） |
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
  - 业务展示固定使用上海时间，见 `src/lib/time.ts`。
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
| `npm run smoke`（26 项端到端检查） | 全部通过：对话→确认卡→验证码→预约、落库时间、已占用时段拦截、**并发防超卖**、店主绑定与确认、签名链接拒绝、Cron 鉴权、快进完成、评价、通知投递 |
| 浏览器移动端视图 | 欢迎区、发型卡、门店卡、已选款式气泡、确认卡（含验证码）显示正常 |
| Docker 镜像 | **本机没有安装 Docker，未实际构建**。standalone 产物已经单独验证；`Dockerfile` 和 compose 需要在 ECS 或装有 Docker 的机器上首次构建时验证 |

---

## 7. 上线前还需要完成（框架中已预留位置）

| # | 事项 | 位置 |
|---|---|---|
| 1 | 阿里云短信 SDK 接入（签名和模板审核通过后） | `src/lib/adapters/sms.ts` → `aliyunSend` |
| 2 | 阿里云内容安全（文本审核）——**合规必需** | `src/lib/adapters/moderation.ts` |
| 3 | 正式服务号：安全模式 AES 解密，以及类目模板字段映射 | `src/app/api/wechat/route.ts`、`adapters/wechat.ts` |
| 4 | 发型实拍图上传 OSS，并配置 `IMAGE_BASE_URL` | `prisma/seed.ts` 中的 `imageKeys` |
| 5 | 评价“AI 追问”生成摘要（`Review.aiSummary`）；目前只保存原话 | `src/app/api/chat/route.ts` → `captureReviewComment` |
| 6 | 多实例生产环境的限流改用数据库或 Redis（当前为进程内限流） | `src/lib/http.ts` → `rateLimit` |
| 7 | 用户协议、隐私政策正式文本；对话记录 180 天清理任务 | — |
| 8 | 关闭 `DEMO_MODE`，并替换全部密钥 | `.env` |
