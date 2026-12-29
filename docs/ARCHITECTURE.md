# 技术架构与设计说明（多场景 AI 预约服务平台）

> 本文描述本仓库**已落地的完整技术架构**（`src/core` 通用底座 + `scenes/rental` 房产看房与按天租房旗舰场景 + `scenes/haircut` 理发预约验证场景 + 多租户商业化与成本护栏），并列出关键工程权衡与上线前真实待办。
>
> 配套专题文档：
> - 评分对比与整改台账：[docs/v0/ENGINEERING_SCORECARD.md](./v0/ENGINEERING_SCORECARD.md)
> - 套餐额度与运维 SQL：[docs/v0/ENGINEERING_PLAN_AND_QUOTA.md](./v0/ENGINEERING_PLAN_AND_QUOTA.md)
> - 视频 CDN 控制台配置清单：[docs/v0/ENGINEERING_VIDEO_CDN_GUARDRAILS.md](./v0/ENGINEERING_VIDEO_CDN_GUARDRAILS.md)
> - 看房时段规则与一致性护栏：[docs/RENTAL_VIEWING_AND_TURN_GUARD.md](./RENTAL_VIEWING_AND_TURN_GUARD.md)
> - 既有评价核对与路线图：[docs/EVALUATION_CROSSCHECK.md](./EVALUATION_CROSSCHECK.md)

---

## 1. 总体架构

```mermaid
flowchart TB
  subgraph Client["前端 H5（微信内 / 手机浏览器）"]
    SHELL["通用 ChatApp 壳层（按 sceneId 驱动）"]
    RLIST["/rental/listings（Intercepting Overlay + 勾选 AI 对比）"]
    MLIGHT["全局单实例 MediaLightbox（按需申请签名播放）"]
    MWORK["商户移动工作台（审批 + 线下锁档 RentalBlock）"]
    HGAL["/gallery（理发图库拦截层）"]
  end

  subgraph Edge["入口与网关（Next.js Route Handlers）"]
    BOOT["GET /api/scenes/[scene]/bootstrap"]
    CHAT["POST /api/chat（NDJSON 流式，maxDuration=60）"]
    RAPI["/api/rental/orders · /blocks · /listings · /media/[id]/play"]
    HAPI["/api/bookings · /styles · /merchant · /session（理发兼容）"]
    WX["/api/wechat（带参 QR + AES）· /api/auth/wx/*"]
    CRON["GET /api/cron/tick（Jobs · 到期提醒 · CDN 对账）"]
  end

  subgraph Core["通用底座 src/core（零业务依赖）"]
    AG["agent v2：快车道 · 工具循环 · V5a 核验 · reconcileTurn · 降级"]
    LLM["llm：qwen-plus / qwen-turbo · Embedding · AgentTrace"]
    RAG["rag：Metadata 过滤 + Cosine/Bigram RRF 混合检索"]
    BIZ["provider · plan · quota · media（CDN A 型签名）· tokens"]
    WF["workflow（FOR UPDATE 状态机）· jobs（SKIP LOCKED 队列）"]
    AD["adapters：wechat · wechat-crypto · sms · notifier · aliyun · moderation"]
  end

  subgraph Scenes["业务场景插件 src/scenes"]
    SR["rental：9 工具 · 双 GIST · 阶梯算价 · 统一时段网格 · 对比摘要"]
    SH["haircut：7 工具 · 预约状态机 · 评价"]
  end

  subgraph Infra["数据层与外部服务"]
    DB[("PostgreSQL 17（本地内置 / Neon / RDS）<br/>共享主数据 · 商户隔离 · 双 GIST · Quota · Trace · AuditLog")]
    EXT["百炼 DashScope · 微信服务号 · 企微机器人 · 阿里云 OSS/CDN/短信"]
  end

  SHELL --> BOOT & CHAT
  SHELL -.-> RLIST & MLIGHT & HGAL
  MWORK --> RAPI
  RLIST --> RAPI & CHAT
  MLIGHT --> RAPI
  CHAT --> AG --> SR & SH
  SR --> RAG & BIZ & WF
  SH --> WF
  AG --> LLM
  RAPI --> SR
  HAPI --> SH
  CRON --> WF & BIZ & AD
  WX --> AD
  RAG & WF & BIZ --> DB
  LLM & AD -.-> EXT
```

### 三层职责划分
1. **前端交互层**：不保存权威业务状态，刷新后由 `/api/scenes/[scene]/bootstrap` 与 `/api/chat/history` 恢复；卡片渲染器由 `src/scenes/ui.ts` 注册，漏写任何一种卡片类型在编译期即报错。
2. **Agent 编排层**：只允许调用 `read` / `draft` / `propose` 工具，输出文字、卡片（直推前端）与快捷回复；**没有任何工具能直接写入业务订单表**。
3. **确定性事务层**：签名令牌校验、权限审计、状态机 `FOR UPDATE` 行锁、PostgreSQL `EXCLUDE USING gist` 防撞、Outbox `Job` 异步通知全部由确定性代码完成。

---

## 2. 技术栈与关键选型

| 层 | 选型 | 关键取舍 |
|---|---|---|
| 框架 | **Next.js 16.5（App Router + Turbopack）** + React 19 + TS | 启用 `cacheComponents` 与 `@overlay` 拦截路由（图库/房源库打开不丢对话滚动位置与状态）；国内构建禁用 Google Fonts |
| 样式 | Tailwind CSS 4 | 暖白画布（`#FAF8F5`）+ 深青主色（`teal-700`），移动端优先，点击热区 ≥ 44px |
| ORM | **Prisma 7.10** + `@prisma/adapter-pg` | 稳定版，显式要求数据库默认会话时区为 `UTC`（防 8 小时偏移） |
| 数据库 | **PostgreSQL 17**（本地 `embedded-postgres` → Neon → 阿里云 RDS） | 零额外向量库：以标准 `Float[]` + Bigram 实现开箱即跑的混合 RRF 检索，并预留 `pgvector` 切换封装；并发防撞靠 `btree_gist` |
| 大模型 | `openai` SDK 直连阿里云百炼 OpenAI 兼容接口 | 依赖极轻、完全掌控 NDJSON 流式协议与 `reset` 洁净降级语义；无 Key 时自动走规则引擎 |
| 鉴权校验 | `jose`（HS256）+ Zod 4 | Zod 同时作为服务端入参校验与 LLM Function Calling JSON Schema 的单一事实来源 |
| 部署 | Vercel Hobby（演示）/ Docker standalone（ECS 生产） | 同一份代码通过 `BUILD_STANDALONE=1` 切换；`Dockerfile` 构建期兼容空 `public/` 目录 |

---

## 3. 分层结构与依赖强制规则

```text
app/ ──► scenes/ ──► core/
  │         ▲          ▲
  └──► components/ ────┘
```

- `eslint.config.mjs` 通过 `no-restricted-imports` 强制：**`core/` 严禁反向引用 `scenes/`、`components/`、`app/`**；按 `src/scenes/*` 目录自动生成规则，**禁止场景之间互相引用内部模块**。
- `scenes/<x>/cards.ts` 保持客户端安全（仅类型与 Zod 动作 schema，禁引 DB/Node）。
- 异步任务存库自动加场景前缀（如 `rental.notify`、`haircut.expire_booking`），由 `buildJobHandlers` 防重名。
- 对话隔离唯一键为 `(userId, sceneId, scopeKey)`：既隔离不同业务场景，也隔离同场景下的聚合态与不同商户私域态。

### 3.1 新增业务场景的最小步骤
1. 新建 `src/scenes/<name>/`（`cards.ts`、`prompt.ts`、`tools.ts`、`fallback.ts`、`workflow.ts`、`domain/`、`ui/CardView.tsx`、`index.ts`）。
2. 用 `defineScene(...)` 组装并在 `src/scenes/index.ts`、`cards.ts`、`ui.ts` 各登记一行。
3. 在 `prisma/schema.prisma` 新增业务表与数据库级并发约束，迁移生效。
4. 入口传入 `scene: "<name>"` 并复用 `ChatApp` 壳层与 `/api/scenes/[scene]/bootstrap`。

---

## 4. 核心技术设计深潜

### 4.1 单体 Agent v2 运行时与可靠性护栏

相关代码：[`src/core/agent/chat.ts`](../src/core/agent/chat.ts)、[`runner.ts`](../src/core/agent/runner.ts)、[`tool.ts`](../src/core/agent/tool.ts)、[`verify.ts`](../src/core/agent/verify.ts)、[`context.ts`](../src/core/agent/context.ts)、[`src/scenes/rental/reconcile.ts`](../src/scenes/rental/reconcile.ts)。

```mermaid
flowchart TD
  IN["POST /api/chat（text 或 action）"] --> RL["跨实例限流 QuotaCounter（20次/分钟/用户）"]
  RL --> TYPE{"输入类型？"}
  TYPE -->|"action（点按钮/卡片）"| ACT["runSceneAction（0 Token）<br/>捕获 ToolError 透传业务原因"]
  TYPE -->|"text"| MOD["moderateText + interceptText"]
  MOD --> FAST{"tryFastPath？（0-Token 高置信短语）"}
  FAST -->|"命中"| SAVE["saveSlots + Message + AgentTrace"]
  FAST -->|"未命中"| QUOTA{"LLM 启用且未超日配额？"}
  QUOTA -->|"否"| FB["runFallback（规则引擎兜底）"]
  QUOTA -->|"是"| LOOP["runToolLoop（最多 5 轮 / 25s 总时限）<br/>draft 顺序 → read 并发 → propose 顺序"]
  LOOP -->|"超时/报错"| RESET["emit reset 清空半截气泡"] --> FB
  LOOP -->|"完成"| V5A["V5a 事实账本核验（金额/折扣 <1ms）"]
  V5A --> REC["Scene.reconcileTurn（文字与卡片一致性纠错）"]
  REC --> SAVE
  ACT --> SAVE
  FB --> SAVE
```

关键工程设计：
1. **结构级权限边界**：`ToolKind = "read" | "draft" | "propose"`；`propose` 工具仅签发 15 分钟有效 HS256 提案令牌，落库时服务端**只信令牌内商户/房源/价格/时间**，不信前端字段。
2. **「视图」与「推理」分离**：工具返回 `{ result, cards, suggestions, facts }`。卡片直推前端，大模型只读精简 `result`，既防篡改价格又大幅省 Token。
3. **双档模型路由与前缀缓存**：`selectModelTier` 区分 `fast`（`qwen-turbo`）与 `main`（`qwen-plus`），若 `fast` 连续 Zod 参数校验出错自动升档至 `main`；系统提示词拆分为 `staticPrefix`（规则置顶命中 Prompt Cache）+ `dynamicTail`（当前时间、私域范围与三段分层记忆 `preferences / explore / orderDraft`）。
4. **收尾轮防截断与洁净降级**：剩余时间不足 `WRAP_UP_RESERVE_MS`（8s）或到达最后一轮时，强制 `tool_choice: "none"` 收尾；流式中途异常时发送 `{ t: "reset" }` 通知前端清空半截气泡再走 `runFallback`。
5. **V5a 确定性事实账本核验**：每轮工具登记真实金额与折扣到 `FactLedger`，输出结束后以正则解析模型文本中的金额/折扣并逐一比对，发现不可溯源数值立即追加校对提示并记入 `AgentTrace.factCheckMismatch`。
6. **文字与卡片一致性护栏（`reconcileTurn`）**：针对“模型未调用工具或工具报错后仍说‘已生成确认卡，请点击确认’”的幻觉路径，[`reconcileRentalTurn`](../src/scenes/rental/reconcile.ts) 自动检测承诺语与本轮可操作卡片集合：缺卡时下发 `reset` 撤回错误文字，保留其他卡片并重新下发可选时段/日历卡（绝不用可能过期的草稿补发确认卡）。
7. **完整同源工具摘要**：
   - `checkViewingSlots` 不再截断前 4 天 / 每天前 3 个 `sampleTimes`，而是由同一份网格数据完整生成未来 7 天的 `freeCount / totalSlots / freeRanges / unavailableTimes`（[`summarizeDaySlots`](../src/scenes/rental/domain/viewing.ts)）。
   - `checkStayCalendarAndQuote` 返回 45 天窗口内合并后的 `calendarWindow.fullDateRanges`（[`mergeFullDateRanges`](../src/scenes/rental/domain/availability.ts)）。
   - 配套提示词硬规则：只能引用上述摘要字段描述可约情况，且仅在工具返回 `proposed=true` 时才可声称确认卡已生成。
8. **全链路观测**：每轮对话后台异步写入 `AgentTrace`（channel、model、toolRounds、toolCalls、prompt/cached/completion tokens、ragTopScore、factCheckMismatch、ttftMs、totalMs、fallbackReason），配合 `scripts/eval-rental.ts` 量化回归。

### 4.2 共享地理主数据 + 双层混合 RAG 检索

相关代码：[`src/core/rag/chunk.ts`](../src/core/rag/chunk.ts)、[`ingest.ts`](../src/core/rag/ingest.ts)、[`search.ts`](../src/core/rag/search.ts)、[`src/scenes/rental/domain/discovery.ts`](../src/scenes/rental/domain/discovery.ts)、[`media.ts`](../src/scenes/rental/domain/media.ts)。

- **数据层双轨联动**：
  - 平台维护标准 `City → District → Community` 主表与共享软知识 `KnowledgeDoc`（`sha256` 幂等增量入库）/`KnowledgeChunk`（绑定 `cityId / districtId / communityId`）；
  - 商户房源 `Property` 通过 `communityId` 强外键关联标准小区，彻底消除多商户命名漂移。
- **两层检索流程**（复合工具 `discoverProperties` 单轮完成）：
  1. **共享知识层**：`searchKnowledge` 先按 `sceneId + cityId` 元数据硬过滤，再用向量余弦（0.65）+ 中文 Bigram（0.35）做 **RRF 融合排序**（`RRF_K = 40`），输出 `knowledge_sources` 卡片与 `grounded` 置信度门控；无向量时平滑退化为纯词法检索。
  2. **房源业务层**：SQL 硬过滤（私域 `providerId`、挂牌类型、预算、卧室、电梯/海景、`hasVideo`、以及**真实连续空房**）→ 零结果自动**柔性松绑**（顺延档期 / 放宽预算 15% / 放宽次级标签并显式返回 `relaxedReason`）→ 融合房源纯描述与已审核视频 `caption / aiSummary` 重排 → 确定性算价产出 `property_comparison` 卡片。
- **红线**：**价格、折扣、空档期绝不进入 `descriptionEmbedding`**，杜绝语义检索返回过期价格脏读。

### 4.3 房产数据模型、双 GIST 并发防撞与确定性计价

核心实体（[`prisma/schema.prisma`](../prisma/schema.prisma)）：

```mermaid
erDiagram
  Provider ||--o{ ProviderMember : "成员(OWNER/STAFF)"
  Provider ||--o{ ViewingStaff : "带看顾问"
  Provider ||--o{ Property : "租户隔离"
  City ||--o{ District : "片区"
  District ||--o{ Community : "小区"
  Community ||--o{ Property : "强外键"
  Property ||--o{ PropertyMedia : "多图与实拍视频"
  Property ||--o{ RentalUnit : "物理套间(默认1:1)"
  RentalUnit ||--o{ RentalBlock : "线下手动锁档"
  RentalUnit ||--o{ PropertyOrder : "STAY 租房档期"
  ViewingStaff ||--o{ PropertyOrder : "VIEWING 看房时段"
  PropertyOrder ||--o{ PropertyOrderEvent : "状态审计流水"
```

1. **双 PostgreSQL GIST 排他约束**（应用预检 + 数据库硬兜底，Prisma 7 `23P01` 统一解包为 `409`）：
   - **看房防撞**（`ViewingStaff` 维度）：`EXCLUDE USING gist ("staffId" WITH =, tstzrange("startAt","endAt",'[)') WITH &&) WHERE (kind='VIEWING' AND status IN ('PENDING','CONFIRMED'))`；写入前先锁 `ViewingStaff FOR UPDATE` 避免 GIST 死锁。
   - **租房防超卖**（`RentalUnit` 维度）：`EXCLUDE USING gist ("unitId" WITH =, daterange("checkIn","checkOut",'[)') WITH &&) WHERE (kind='STAY' AND status IN ('PENDING','CONFIRMED','CHECKED_IN'))`；半开区间 `[)` 天然支持同日退房/入住无缝衔接。
   - 线下电话/微信订出的档期通过 `RentalBlock` 锁档，与线上订单统一参与空房计算与重叠拦截。
2. **统一看房时段网格**：
   - 商户顾问目前取该商户下首个启用的 `ViewingStaff`（买卖与租房意图共用日程，后续多顾问按需扩展）。
   - 实地（45 分钟）与微信视频（30 分钟）在**时段选择卡上共用同一组时间点**（按最长的 45 分钟留位、30 分钟步长；09:00–18:00 窗口共 17 格，最后一格 17:00），防止切换方式后越过关门时间。落单时仍按实际方式记录占用时长，且服务端 `isViewingSlotInGrid` 复核营业时间与步长对齐。
   - 目标房未来 7 天有在住租客时，卡片自动提示并默认推荐 30 分钟微信视频带看。
3. **确定性逐日阶梯算价**：[`pricing.ts`](../src/scenes/rental/domain/pricing.ts) 按默认日价 + 淡旺季/节假日覆盖逐日累加，再乘总天数阶梯折扣率（如 7 天 9 折 / 30 天 7.2 折 / 90 天 6.2 折）；AI 绝不心算。
4. **通用状态机与 Outbox 队列**：`runWorkflowTransition` 在单事务内完成「鉴权 → `FOR UPDATE` 行锁 → 状态合法性 → 守卫 → 更新 + 流水 → 副作用（写入/取消 `Job` 与向对话追加 `event` 消息）」。`Job` 使用 `SELECT … FOR UPDATE SKIP LOCKED` 多实例安全领取，支持 5 次指数退避重试与 5 分钟卡死回收。

### 4.4 双态多租户、统一服务号与商业化护栏

1. **双态隔离与鉴权**：
   - 聚合态（`scopeKey = "city:yintan"`）与私域态（`scopeKey = "city:yintan:p:<providerId>"`）共用城市共享知识，但私域态的房源查询、对比、看房、算价与 AI 摘要全部在 SQL 层强制绑定 `providerId`。
   - 商户后台接口严守「先读资源拿 `providerId` → 调 [`assertProviderAccess`](../src/core/provider.ts) 验成员归属 → 越权写 `AuditLog` 并抛 `403`」。
2. **统一服务号带参二维码 + AES 安全模式**：
   - [`src/core/adapters/wechat.ts`](../src/core/adapters/wechat.ts) 调 `QR_LIMIT_STR_SCENE` 为每家商户生成带参永久二维码（单号上限 10 万个）；关注（`subscribe qrscene_*`）与扫码（`SCAN`）统一由 [`src/scenes/wechat.ts`](../src/scenes/wechat.ts) 路由直达对应商家私域 H5。
   - [`src/core/adapters/wechat-crypto.ts`](../src/core/adapters/wechat-crypto.ts) 实现 WXBizMsgCrypt AES-256-CBC + `msg_signature` + `appid` 防重放；配置 `WECHAT_AES_KEY` 后 `/api/wechat` 强制拒收明文包。
   - 多通道通知 [`notifier.ts`](../src/core/adapters/notifier.ts)：用户优先微信模板消息、失败短信兜底；商户同步投递模板消息 + 短信 + 企业微信群机器人。
3. **三档年费套餐与宽限策略**（[`src/core/plan.ts`](../src/core/plan.ts)）：
   - `Provider` 新增强类型字段 `plan`（`BASIC/STANDARD/TEAM`）、`planExpiresAt`、`planOverrides`（个别加购/赠送）。
   - 额度常量：¥999（2 顾问 / 30 在架 / 20GB / 200 次日 AI 对比）、¥1,999（5 / 100 / 60GB / 600）、¥3,999（10 / 250 / 200GB / 1,500）。
   - **并发防突破**：`importRentalBundle` 事务内按 `providerId` 排序对 `Provider` 行加 `FOR UPDATE` 锁后校验在架净新增，超额抛 `PlanLimitError` 整批回滚。
   - **不丢单原则**：到期后 **7 天宽限期**全功能 + 每日企微/模板/短信续费提醒（[`plan-reminder.ts`](../src/core/plan-reminder.ts)）；进入 `LAPSED` 后仅拦截新增房源、视频播放与 LLM 对比（回退确定性对比表），保留已有房源封面与全部预约审批流程。
4. **视频 CDN 流量三层护栏**（[`media.ts`](../src/core/media.ts)、[`media-play.ts`](../src/scenes/rental/domain/media-play.ts)、[`video-reconcile.ts`](../src/core/video-reconcile.ts)）：
   - **第一层（应用按次签发 + 计量）**：卡片 payload 中视频 `url` 恒为 `null`（不进入对话历史）；用户点击播放才 `POST /api/rental/media/[id]/play`，校验 `APPROVED` + 在架 + 限流（用户 10/分钟、IP 30/分钟）+ 商户权益，2 小时内同用户同视频去重，首次按「时长 × `VIDEO_MAX_KBPS`」向上取整估算 MB 扣减 `QuotaCounter` 月桶（`video:mb:{yyyyMM}:{providerId}`）；超额自动 `refundQuota` + `clearQuota` 并返回 `fallback`，前端降级为封面 + 预约微信视频带看。
   - **第二层（阿里云 OSS/CDN）**：视频 Bucket 私有读 + 私有回源授权 + CDN **A 型鉴权**（回拨 `timestamp` 将实际有效期收敛至 `clamp(durationSec × 3, 10min, 2h)`）+ Referer 白名单（允许空 Referer 兼容微信 X5）+ 单 IP 限频 + **日流量 200GB 全局封顶 / 120GB 预警**。
   - **第三层（入口收敛 + T+1 对账）**：非 `DEMO_MODE` 下导入强制要求视频 `storageKey` 匹配 `providers/{providerId}/videos/` 前缀并禁止 `hlsUrl` 外链；每日 10 点后 cron 拉取阿里云 CDN `DescribeDomainUsageData` 域名总流量对比 `Σ 商户估算 MB`，超 `1.3× + 1GB` 推送运维企微群。
   - **本地 Demo 回退**：`DEMO_MODE=true` 且未配 `MEDIA_BASE_URL` 时，`localDemoVideoUrl` 安全读取 `public/<storageKey>`（防路径穿越），支持 Range 拖动；生产永不走此路径。

### 4.5 安全、限流与关键工程细节
- **可信客户端 IP**：`clientIp()`（[`src/core/http.ts`](../src/core/http.ts)）仅读取反向代理覆盖写入的 `X-Real-IP`（nginx 设 `proxy_set_header X-Real-IP $remote_addr`），彻底堵住 `X-Forwarded-For` 首段伪造绕过限流。
- **跨实例原子限流**：`src/core/quota.ts` 用单条 PostgreSQL `INSERT ... ON CONFLICT DO UPDATE` 实现过期重置与自增，覆盖聊天、短信、匿名会话创建（20/IP/小时，防换号刷 AI 配额）、房源库列表（60/IP/分钟）、视频播放。
- **UTC 时区红线**：`@prisma/adapter-pg` 默认会话时区为 UTC；迁移 `db_timezone_utc` 强制设置数据库默认时区，`/api/health` 实时检查非 UTC 返回 500；业务展示固定用 `src/core/time.ts` 的上海时区工具。
- **微信 H5 缓存与流式**：HTML 统一 `Cache-Control: no-cache`；`/api/chat` 禁用 nginx 缓冲（`proxy_buffering off` + `X-Accel-Buffering: no`）。

---

## 5. 环境与部署三阶段

| 阶段 | 应用 | 数据库 | 定时任务 | 微信 / 短信 / LLM / 视频 |
|---|---|---|---|---|
| 本地开发 | `npm run dev` | `npm run db:local`（PG 17） | `npm run cron:local` | off / mock / mock 或 dashscope / `public/` 本地视频 |
| 演示（免费） | Vercel Hobby（`sin1`） | Neon 新加坡（`-pooler`） | cron-job.org 每分钟 | 测试号 / mock / dashscope / 可选外链演示 |
| 生产（阿里云） | ECS + Docker Compose（nginx + web + cron） | RDS PG 17（同 VPC） | compose `cron` 容器 | 认证服务号(AES) / 阿里云短信 / dashscope / 私有 OSS + CDN A 型鉴权 |

---

## 6. 已验证状态与测试覆盖

`LLM_MODE=mock npm test` 一键运行全部 **9 个测试套件共 62 个用例**（与 [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) 一致），另配 `npm run eval:rental` 离线评测与 `npm run smoke` 端到端冒烟：

| 套件 | 覆盖重点 |
|---|---|
| `scene.test.ts`（8） | 插件契约、写工具拒绝、Zod 导出 Schema、状态机、任务前缀、令牌用途隔离 |
| `agent-loop.test.ts`（12） | 工具循环、并发/顺序调度、超时强制收尾、错误脱敏与降级 |
| `booking-card.test.tsx`（1） | 卡片渲染基础回归 |
| `phase0.test.ts`（6） | Provider 鉴权/审计、双档路由、V5a 核验、PG 原子配额、RAG RRF |
| `rental.test.ts`（4） | 阶梯算价、共享 RAG 与视频筛选重排、柔性松绑、**双并发 GIST 防撞**、带参 QR 与多通道通知 |
| `phase2.test.ts`（6） | 双态房源库、跨商户审计、RentalBlock 锁档、单次流式 AI 对比与 V5a、批量导入幂等与向量回写 |
| `plan.test.ts`（14） | 三档额度、宽限状态机、并发导入行锁、CDN A 型签名、本地 Demo 视频安全检查、播放去重/回退、外链拦截、`clientIp`、微信 AES 加解密、阿里云 RPC 签名、对账告警 |
| `viewing-slots.test.ts`（7） | 时段分组不截断、实地/视频统一网格、`isViewingSlotInGrid`、`summarizeDaySlots`、`mergeFullDateRanges`、工具结果完整性与卡片同源、系统提示词规则 |
| `turn-consistency.test.ts`（5） | 无工具承诺/工具报错承诺纠正、正常路径不误伤、卡片点选失败透传提示并刷新时段 |

---

## 7. 上线前真实待办（与最新代码对齐）

| 优先级 | 事项 | 说明 / 位置 |
|---|---|---|
| P0 | 阿里云 OSS/CDN 控制台配置 | 按 [ENGINEERING_VIDEO_CDN_GUARDRAILS.md](./v0/ENGINEERING_VIDEO_CDN_GUARDRAILS.md) 执行私有读、A 型鉴权、日 200GB 封顶、120GB 预警与验收 |
| P0 | 生产环境变量与 CI 首跑确认 | 配齐 `MEDIA_BASE_URL` / `MEDIA_CDN_AUTH_KEY` / `OPS_WECOM_WEBHOOK` / `WECHAT_AES_KEY`，关闭 `DEMO_MODE`；确认 GitHub Actions 首次通过；ECS 前有 SLB 时开启 nginx `realip` |
| P0 | 阿里云短信实接（依赖主体资质） | `src/core/adapters/sms.ts` → `aliyunSend`（当前抛错，仅 `mock` 可用） |
| P1 | 正式服务号类目模板映射 & AES 联调 | `src/core/adapters/wechat.ts` → `toTemplateData`（当前仅单通用模板 `WECHAT_TPL_GENERIC`） |
| P1 | 内容安全实接 | `src/core/adapters/moderation.ts` 当前仅限长度 500 字；需接入文本/图片/视频审核，随自助上传同步上线 |
| P1 | 商户自助管理与用量展示 | 工作台目前只有「订单审批 / 线下锁档」，需补在架房源、本月视频用量、到期日展示与运营开通续费界面（当前靠 SQL） |
| P2 | Phase 3 视频/图文自助录房 | 上游 OSS 直传签名、ASR/VLM 抽取、草稿 10 秒核对发布管线尚未实现（设计见 [docs/v0/RENTAL_VIDEO_INGEST_DESIGN.md](./v0/RENTAL_VIDEO_INGEST_DESIGN.md)） |
| P2 | 多顾问派单与顾问上限强制 | 当前取商户首个 `ViewingStaff`，套餐顾问数上限尚无创建入口强制执行 |
| P2 | 监控、备份演练与 `pgvector` | RDS 恢复演练、`/api/health` 与 cron 监控大盘；房源上千套后切 `pgvector` |
| 合规 | 非代码前置事项 | 企业/个体户主体、ICP 备案与 HTTPS、服务号认证、短信签名资质、隐私政策与生成式 AI 合规评估 |
