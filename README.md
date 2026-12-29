# 乳山银滩 AI 预约服务平台（`haircut` + `rental`）

面向小微本地服务商家的**多场景、多租户 AI 原生预约平台**。同一个底座（`src/core`）通过插件契约同时承载两个完整业务场景：

- **旅居房产看房与按天租房（`scenes/rental`，当前旗舰场景）**：`同城聚合 / 商户私域` 双态找房、共享小区 RAG + 房源硬过滤重排、一问即对比、按天阶梯算价、看房时段防撞、房源库勾选 AI 对比、实拍视频按次签名播放与商户工作台。
- **理发预约（`scenes/haircut`，首个验证场景）**：对话选发型 → 预约 → 店家确认 → 双向通知 → 服务完成 → 评价。

> 核心设计哲学：**AI 负责自然语言理解与提议，确定性代码负责业务校验与落库，对话流作为统一的交互与状态总线。**

### 核心文档导航

| 文档 | 定位 |
|---|---|
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | **完整技术架构深潜**（分层、数据模型、Agent v2、RAG、双 GIST 并发、多租户商业化、安全与上线清单） |
| [docs/RENTAL_VIEWING_AND_TURN_GUARD.md](docs/RENTAL_VIEWING_AND_TURN_GUARD.md) | 看房时段统一网格、文字与卡片一致性护栏、完整工具摘要设计 |
| [docs/v0/ENGINEERING_SCORECARD.md](docs/v0/ENGINEERING_SCORECARD.md) | 收费上线基准工程评分对比（6.4 → 7.6）与剩余待办 |
| [docs/v0/ENGINEERING_PLAN_AND_QUOTA.md](docs/v0/ENGINEERING_PLAN_AND_QUOTA.md) | 商户三档年费套餐、额度口径、A–E 落地说明与运维 SQL |
| [docs/v0/ENGINEERING_VIDEO_CDN_GUARDRAILS.md](docs/v0/ENGINEERING_VIDEO_CDN_GUARDRAILS.md) | 阿里云 OSS/CDN 视频流量护栏配置与本地 Demo 视频说明 |
| [docs/EVALUATION_CROSSCHECK.md](docs/EVALUATION_CROSSCHECK.md) | 既有评价逐项核对、风险查漏与规模化路线图 |

> 历史设计稿与阶段方案归档于 [docs/v0/](docs/v0/) 与 [docs/v1/](docs/v1/)；早期方法论文档见 [docs/AGENTIC_PLAYBOOK.md](docs/AGENTIC_PLAYBOOK.md)、[docs/PLATFORM_ASSESSMENT.md](docs/PLATFORM_ASSESSMENT.md)、[docs/AGENT_ARCHITECTURE_ASSESSMENT.md](docs/AGENT_ARCHITECTURE_ASSESSMENT.md)、[docs/AGENT_SCALING_BLUEPRINT.md](docs/AGENT_SCALING_BLUEPRINT.md)。

---

## 一、核心技术精髓（`rental` + 平台底座）

### 1. 单体 Agent v2 与可靠性护栏
- **结构级读写边界**：[`defineTool`](src/core/agent/tool.ts) 将 `ToolKind` 锁死为 `"read" | "draft" | "propose"`，运行时与启动校验（[`defineScene`](src/core/scene.ts)）彻底禁用写库工具。任何下单/预约必须由用户点击携带 HMAC 签名令牌的确认卡，经确定性接口完成。
- **0-Token 快车道 + 双通道分流**：按钮/卡片点击走 `runSceneAction`（零模型费用、毫秒级）；高频短语命中 `tryFastPath` 直接响应；自由文本才进入 `runSceneLLM`。
- **双档模型路由与分段 Prompt Cache**：支持 `fast` / `main` 模型分级（Zod 连续出错自动升档至 `main`），系统提示词拆分为 `staticPrefix`（规则置顶吃前缀缓存）+ `dynamicTail`（动态记忆与阶段）。
- **工具分类并发调度与洁净降级**：`draft` 顺序 → `read` 并发（`Promise.allSettled` + 8s 超时）→ `propose` 顺序；整轮 25s 超时或报错时下发 `reset` 清空半截气泡，平滑切换规则降级引擎 `runFallback`（`mock` 模式同样完整可用）。
- **V5a 确定性事实账本核验**：[`verify.ts`](src/core/agent/verify.ts) 在 <1ms、0 Token 内核对模型文本中的金额与折扣是否可溯源至本轮工具事实，发现矛盾自动追加校对提示。
- **文字与卡片一致性护栏（`reconcileTurn`）**：[`reconcile.ts`](src/scenes/rental/reconcile.ts) 拦截“文字声称已生成确认卡，但本轮无确认卡产出”的模型幻觉——撤回错误承诺并重新下发可选时段/日历卡，避免用过期草稿补发。
- **完整同源工具摘要**：`checkViewingSlots` 返回未来 7 天完整 `freeCount / totalSlots / freeRanges / unavailableTimes`（不再截断 `sampleTimes`），`checkStayCalendarAndQuote` 返回 45 天 `calendarWindow.fullDateRanges`，确保模型转述与卡片严格同源。

### 2. 共享地理主数据 + 双层混合 RAG 检索
- **标准主表防漂移**：平台统一维护 `City / District / Community` 主表与共享知识文档（`KnowledgeDoc / KnowledgeChunk`）；商户房源以 `communityId` 强外键关联，消除多商户小区命名漂移。
- **混合 RRF 检索 + 依据门控**：[`search.ts`](src/core/rag/search.ts) 在 metadata 硬过滤后，以标准 PG `Float[]` 做**余弦相似度（权重 0.65）+ 中文 Bigram 词法（权重 0.35）RRF 融合排序**（`RRF_K = 40`，零扩展开箱即跑，预留 `pgvector` 切换封装），并输出 `grounded` 置信度门控。
- **价格与档期绝不入向量**：`Property.descriptionEmbedding` 仅融合纯语义描述、小区标签与审核通过的媒体 `caption / aiSummary`；租户隔离（`providerId`）、预算、实拍视频与实时空档全部由 SQL 硬过滤兜底，彻底杜绝价格脏读。

### 3. 双态多租户与商业化护栏
- **双态并存防串客**：无商户参数 `/rental?city=yintan` 为**同城聚合态**；带商户参数/二维码 `/rental?p=<providerId>` 为**单商户私域态**。`Conversation.scopeKey` 按 `(userId, sceneId, scopeKey)` 隔离记忆，私域 SQL 强过滤 `providerId`。
- **统一服务号带参二维码 + AES 安全模式**：[`scenes/wechat.ts`](src/scenes/wechat.ts) 支持单个认证服务号生成带参永久二维码（`QR_LIMIT_STR_SCENE`，上限 10 万个）直达商家私域；[`wechat-crypto.ts`](src/core/adapters/wechat-crypto.ts) 实现 WXBizMsgCrypt AES-256-CBC 安全模式，配置 `WECHAT_AES_KEY` 后拒收明文包。
- **三档年费套餐与宽限降级**：[`src/core/plan.ts`](src/core/plan.ts) 统一定义 `BASIC`（¥999：2 顾问 / 30 在架 / 20GB 视频）、`STANDARD`（¥1,999：5 顾问 / 100 在架 / 60GB 视频）、`TEAM`（¥3,999：10 顾问 / 250 在架 / 200GB 视频）。事务内对 `Provider` 行加 `FOR UPDATE` 锁校验在架净新增；到期 **7 天宽限期**全功能提醒，之后只拦新增，不删存量、不丢订单。
- **视频 CDN 流量三层护栏**：卡片不再下发视频 URL，点击播放才走 `POST /api/rental/media/[id]/play` 按次签发阿里云 CDN **A 型短时效签名**；同用户同视频 2 小时去重、按「时长 × 码率上限」扣商户月桶 MB（超额自动回退并降级封面 + 预约视频带看）；非 `DEMO_MODE` 禁止外部视频直链并强制 `providers/{providerId}/videos/` 前缀；每日 cron 自动比对域名总流量与估算合计告警。
- **可信 IP 与多层限流**：`clientIp()` 仅信任反向代理覆盖写入的 `X-Real-IP`（拒绝伪造 `X-Forwarded-For`）；匿名会话（20/IP/小时）、公开房源列表（60/IP/分钟）、视频播放与 AI 对话均基于 PG `QuotaCounter` 实现跨实例原子限流。

---

## 二、系统全景架构

```mermaid
flowchart TB
  subgraph Entry["统一入口与前端 H5"]
    R_USER["/rental（聚合态 / ?p= 私域态 / ?mode=buy|rent）"]
    R_LIST["/rental/listings（拦截层房源库 + 勾选 AI 对比）"]
    R_MCH["/rental?m=orderId|blocks（商户审批与线下锁档）"]
    H_USER["/ 与 /gallery（理发预约兼容场景）"]
    MEDIA_BOX["全局单实例 MediaLightbox（按需签名播放）"]
  end

  subgraph API["Next.js Route Handlers"]
    A_BOOT["GET /api/scenes/[scene]/bootstrap"]
    A_CHAT["POST /api/chat（NDJSON 流式）"]
    A_RENT["/api/rental/orders · /blocks · /listings · /media/[id]/play"]
    A_WX["/api/wechat（带参 QR + AES）· /api/auth/wx/*"]
    A_CRON["GET /api/cron/tick（Jobs · 到期提醒 · 对账）"]
  end

  subgraph Core["通用底座 src/core"]
    AG["agent v2（快车道 · 工具循环 · V5a 核验 · 降级）"]
    LLM["llm（qwen-plus/turbo · Embedding · AgentTrace）"]
    RAG["rag（Metadata + Cosine/Bigram RRF）"]
    PLAN["plan · quota · media（CDN A 型签名）· provider"]
    WF["workflow（行锁状态机）· jobs（SKIP LOCKED）"]
  end

  subgraph Scene["业务插件 src/scenes"]
    SR["rental（9 工具 · 双 GIST · 阶梯算价 · reconcileTurn）"]
    SH["haircut（7 工具 · 预约状态机 · 评价）"]
  end

  subgraph Infra["PostgreSQL 单库 & 外部服务"]
    DB[("PG 17：共享地理/RAG · 商户隔离 · 双 GIST · Quota · Trace")]
    EXT["百炼 LLM/Embed · 微信服务号 · 企微 · 短信 · 阿里云 OSS/CDN"]
  end

  R_USER --> A_BOOT & A_CHAT
  R_LIST --> A_RENT & A_CHAT
  R_MCH --> A_RENT
  R_USER -.-> MEDIA_BOX --> A_RENT
  H_USER --> A_CHAT

  A_CHAT --> AG --> SR & SH
  SR --> RAG & PLAN & WF
  SH --> WF
  AG --> LLM
  A_RENT --> SR
  A_CRON --> WF & PLAN & EXT
  A_WX --> EXT
  RAG & WF & PLAN --> DB
  LLM & WF -.-> EXT
```

---

## 三、目录结构与分层边界

```text
src/
├── core/                       【核心底座】零业务耦合（ESLint 强制）
│   ├── scene.ts                Scene 插件契约（含 reconcileTurn 钩子）
│   ├── workflow.ts             通用行锁状态机引擎 runWorkflowTransition
│   ├── jobs.ts                 SKIP LOCKED 异步队列 + 崩溃回收 + 指数退避
│   ├── provider.ts             多商户成员鉴权与 AuditLog 越权审计
│   ├── plan.ts  plan-reminder.ts  quota.ts   三档套餐、宽限、原子计数与到期提醒
│   ├── media.ts  video-reconcile.ts          CDN A 型签名、Demo 本地回退、T+1 对账
│   ├── agent/                  chat · runner · tool · context · verify · parse
│   ├── llm/                    client（双档单例）· trace（AgentTrace 账本）
│   ├── rag/                    chunk · ingest · search（混合 RRF）
│   └── adapters/               wechat · wechat-crypto · sms · notifier · aliyun · moderation
├── scenes/
│   ├── index.ts · cards.ts · ui.ts · wechat.ts   场景注册表与带参 QR 路由
│   ├── rental/                 【旗舰场景】房产看房与按天租房
│   │   ├── index.ts  cards.ts  prompt.ts  tools.ts  fallback.ts  reconcile.ts  workflow.ts
│   │   ├── domain/             discovery · pricing · viewing · availability · order · media · media-play · compare-summary · import · notify · tokens
│   │   └── ui/                 PropertyCards · PickerCards · OrderCards · Listings · MediaLightbox · MerchantPanel
│   └── haircut/                【验证场景】理发预约（结构对称）
├── components/                 通用 ChatApp 壳层、CardView、Composer、MessageList
└── app/                        Next.js App Router 页面、@overlay 拦截层与薄 Route Handlers
prisma/                         schema.prisma（core + haircut + rental）· seed.ts · seed-rental.ts
knowledge/rental/yintan/        共享城市/片区/小区 RAG 知识源 Markdown
scripts/                        9 个测试套件 + eval-rental.ts（离线评测）+ rental-import.ts + kb-sync.ts + smoke.mjs
```

依赖方向由 `eslint.config.mjs` 自动强制：`app/ → scenes/ → core/`、`components/ → core/protocol`，禁止 `core` 反向依赖业务层，禁止场景之间互相引用内部模块。

---

## 四、技术栈

- **前端 / 服务端**：Next.js 16.5（App Router、Turbopack、`cacheComponents`）、React 19、TypeScript、Tailwind CSS 4
- **数据与校验**：Prisma 7.10 + PostgreSQL 17（`btree_gist` 双排他约束；本地 `embedded-postgres` → 演示 Neon → 生产阿里云 RDS）、Zod 4、`jose`（HS256）
- **AI 与检索**：`openai` SDK 直连阿里云百炼 OpenAI 兼容接口（`qwen-plus` / `qwen-turbo` / `text-embedding-v3`）；无 Key 时走规则降级引擎
- **部署**：Vercel Hobby + cron-job.org（演示）/ 阿里云 ECS + Docker Compose（生产：nginx + web + cron）

---

## 五、工程质量评估（收费上线基准）

基于最新代码与自动化测试结果，按「向付费小微商家正式收费上线」基准进行加权评估（详细证据与上线前待办见 [docs/v0/ENGINEERING_SCORECARD.md](docs/v0/ENGINEERING_SCORECARD.md)）：

| 维度 | 权重 | 修复前 | 当前 | 说明 |
|---|:-:|:-:|:-:|---|
| 架构分层与插件化 | 10% | 8.5 | **8.6** | 单向依赖由 ESLint 强制，双场景真插件解耦 |
| AI Agent 工程 | 10% | 8.5 | **8.6** | `read/draft/propose` + V5a 核验 + `reconcileTurn` + 完整工具摘要 |
| 数据模型与并发可靠性 | 10% | 8.5 | **8.7** | 双 GIST 防撞 + 行锁额度校验 + `SKIP LOCKED` 队列 |
| 多租户隔离与商业化 | 15% | 5.0 | **7.2** | 三档套餐、7 天宽限、到期提醒（待补自助后台与顾问上限强制） |
| 安全与防滥用 | 15% | 6.0 | **7.4** | `X-Real-IP`、会话/列表限流、微信 AES 安全模式（待与真实服务号联调） |
| 成本护栏 | 15% | 4.0 | **7.5** | 视频 A 型签名、月桶计量与对账（需先在阿里云完成控制台配置） |
| 可观测与运维 | 10% | 5.5 | **6.5** | `AgentTrace`、`AuditLog`、GitHub Actions CI（待补监控大盘与备份演练） |
| 测试与代码质量 | 10% | 7.0 | **7.8** | 9 个测试套件共 62 用例全绿 + `eval:rental` 离线评测 |
| 收费上线功能完备度 | 5% | 6.0 | **6.2** | 核心交易与播放闭环完整；视频上传 → ASR → 草稿管线待实施 |
| **加权总分** | | **6.4** | **7.6** | 达到可向种子商家收费门槛（前提：完成阿里云配置与短信实接） |

---

## 六、本地快速开始

需要 Node.js 20.19 或更高版本，无需 Docker 或 Homebrew。

```bash
npm install
cp .env.example .env              # 默认：mock 规则引擎 + 短信 mock + 演示模式

# 终端 1：启动本地内置 PostgreSQL 17（数据保存在 .local-pg/）
npm run db:local

# 终端 2：初始化数据库、理发与房产种子数据，并启动应用
npx prisma migrate deploy
npm run db:seed && npm run db:seed:rental
npm run dev
# 房产旗舰场景：http://localhost:3000/rental（?mode=buy / ?mode=rent / ?p=provider-yintan-haian）
# 理发验证场景：http://localhost:3000/

# 可选，终端 3：模拟每分钟定时任务（超时、提醒、到期巡检、流量对账）
npm run cron:local
```

> **本地 Demo 视频**：在 `DEMO_MODE=true` 且未配置 `MEDIA_BASE_URL` 时，把视频放到 `public/providers/{providerId}/videos/*.mp4` 即可直接按 Range 播放；未放置文件时优雅降级为封面 + 预约微信视频带看。详见 [docs/v0/ENGINEERING_VIDEO_CDN_GUARDRAILS.md](docs/v0/ENGINEERING_VIDEO_CDN_GUARDRAILS.md)。

---

## 七、常用脚本与测试

| 命令 | 说明 |
|---|---|
| `npm run dev` / `build` / `start` | 开发、构建、启动 |
| `npm run typecheck` / `lint` | 类型检查、ESLint（含分层依赖强约束） |
| `npm run db:local` / `db:migrate` / `db:deploy` | 本地 PG、生成/应用迁移、部署迁移 |
| `npm run db:seed` / `db:seed:rental` | 写入理发 / 房产种子数据 |
| `npm run kb:sync` | 同步 `knowledge/rental/` 共享知识入库与向量（支持 `--force`） |
| `npm run rental:import` | 批量导入房源 JSON 并刷新向量（非 DEMO 强制视频前缀） |
| `npm run rental:merchant:link` / `merchant:link` | 生成房产 / 理发商户绑定链接与带参二维码 |
| `npm run eval:rental` | 房产场景离线评测集 |
| `LLM_MODE=mock npm test` | 依次运行全部 9 个测试套件（62 用例，与 CI 一致） |
| `npm run smoke` | 理发场景端到端冒烟测试（⚠️ 会清空本地业务数据） |

> 本地 `.env` 若开启了 `LLM_MODE="dashscope"`，运行自动化测试请加前缀 `LLM_MODE=mock`，避免触发真实大模型调用。

---

## 八、关键环境变量与部署

完整模板见 [.env.example](.env.example)。核心开关：

| 变量 | 说明 |
|---|---|
| `LLM_MODE` / `DASHSCOPE_API_KEY` | `mock` 或 `dashscope`（`LLM_MODEL` / `LLM_FAST_MODEL` / `LLM_EMBED_MODEL`） |
| `AI_DAILY_QUOTA` | 单用户每日 AI 对话配额（默认 30，超限静默降级规则引擎） |
| `WECHAT_MODE` / `WECHAT_APPID` / `WECHAT_AES_KEY` | `off` / `test` / `prod`；配置 43 位 `WECHAT_AES_KEY` 后强制安全模式 |
| `MEDIA_BASE_URL` / `MEDIA_CDN_AUTH_KEY` / `MEDIA_CDN_AUTH_TTL` | 视频 CDN 域名与 A 型鉴权（生产必填；TTL 须与控制台一致，默认 1800） |
| `VIDEO_MAX_KBPS` / `OPS_WECOM_WEBHOOK` | 视频码率估算上限（默认 3400）、运维企微对账告警群机器人 |
| `SMS_MODE` / `DEMO_MODE` | 生产上线前须实接阿里云短信、关闭 `DEMO_MODE` 并替换全部密钥 |

**演示部署（Vercel Hobby）**：导入仓库（区域 `sin1`）→ 绑定 Neon 新加坡库（`-pooler`）→ 配环境变量与演示域名 → cron-job.org 每分钟请求 `/api/cron/tick`。

**生产部署（阿里云 ECS）**：

```bash
docker compose build
docker compose run --rm migrate          # prisma migrate deploy
docker compose up -d                     # nginx + web + cron（每分钟 tick）
```

> 生产前务必确认数据库默认时区为 UTC（迁移 `db_timezone_utc` 自动设置，`/api/health` 校验）；nginx 已设置 `X-Real-IP $remote_addr`（若前端有 SLB 需启用 `ngx_http_realip_module`）。
