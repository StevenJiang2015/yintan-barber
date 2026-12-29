# 买卖看房与按天租房场景（`scenes/rental`）全局架构与分阶段设计方案

> 本文基于本仓库底座、[schema.prisma](../prisma/schema.prisma)、[ARCHITECTURE.md](./ARCHITECTURE.md)、[PLATFORM_ASSESSMENT.md](./PLATFORM_ASSESSMENT.md) 及 `docs/v0/` 前期调研文档，沉淀多轮评审后已确认的全部核心架构决策，形成从全局设计到分阶段落地的正式设计基线。
> 配套的单体 Agent 运行时优化方案见：[RENTAL_SINGLE_AGENT_V2.md](./RENTAL_SINGLE_AGENT_V2.md)。

---

## 一、核心设计决策总览

| 维度 | 已确认方案 | 核心收益 |
|---|---|---|
| **1. 场景边界** | 统一收口于单场景插件 `scenes/rental`，同时支持自然对话识别/切换与 `?mode=buy` / `?mode=rent` 入口预设 | 天然支持旅居「先租后买」平滑转换，共用城市小区 RAG 与对话记忆 |
| **2. 多商户可见性** | **双态并存**：无商户参数为「同城聚合态」，带商户参数/二维码（`?p=<providerId>`）为「单商户私域态」 | 兼顾平台聚合找房与商户私域引流防串客，双方共享城市小区知识 |
| **3. 共享地理与 RAG** | **双轨联动**：平台维护 `City / District / Community` 标准主表 + 软知识入 RAG 并绑定 ID；商户房源以 `communityId` 强外键关联 | 彻底消除多商户小区命名漂移，支持「RAG 语义圈小区 → ID 精准联查房源」 |
| **4. 房源检索与隔离** | **两层检索**：共享 RAG 查片区小区 + SQL 硬过滤（含私域 `providerId`、实时空档、预算、`hasVideo`）+ 房源单描述向量重排；**价格/档期绝不入向量** | 租户隔离由 SQL 强制兜底，避免价格脏读，同时支持复杂模糊房源筛选 |
| **5. 房型与库存粒度** | `Property`（房源/房型，支持纯售/纯租/租售双挂）+ `RentalUnit`（物理套间，一房一源默认自动 1:1，同房型多套直接增套间） | 延续理发 `Shop → Stylist` 模式，零迁移成本兼容散客业主与托管公寓 |
| **6. 租房计价与流程** | **确定性公式**：逐日基准价（默认日价 + 可选淡旺季/节假日覆盖）累加 × 总天数阶梯折扣率；支持直接按天订档与租前先约看房 | 规则清晰、AI 绝不心算，平滑覆盖短住、月租、季租与淡旺季 |
| **7. 买卖看房防撞** | 以商户「带看人/顾问 `ViewingStaff`（默认 1 人）」做 `tstzrange` GIST 防撞，支持实地/视频两种时长；V1 单次看 1 套（预留多套扩展） | 防止单人房东/顾问同一时段被重复约满；当目标房有在租客时智能提示改视频看房 |
| **8. AI 原生交互与降本** | **一问即对比**（复合发现工具单轮产出 `property_comparison`）+ 0-Token 确定性微调快车道 + 轻量拦截房源库「勾选 2–3 套 → AI 对比」 | 把 AI 模糊多维查询与横向对比优势最大化，同时将 LLM 工具循环从 3–4 轮压至 1 轮 |
| **9. 多图与实拍视频** | 统一 `PropertyMedia` 资产表（商户隔离）；写入期提炼视频 `caption`/`aiSummary` 融入房源向量，查询期零实时视频推理；微信 H5 严守「封面图 + 全局单实例按需播放」；共享小区视频（`Community.sharedMedia`）由平台管理员维护，一期聚焦商户房源自身图文与视频 | 兼顾找房真实感、搜索联动与微信 H5 流畅度，杜绝带宽与 Token 失控 |
| **10. 治理与商户管理** | 共享城市/小区主数据、RAG 知识与小区共享媒体由平台管理员统一维护审核；商户端一期提供移动审批 + 线下锁档工作台（房源走内部管理/导入），二期开放自助后台 + OSS/审核 | 保证共享小区点评客观无广告污染，兼顾首期研发聚焦与后续多商户规模化 |
| **11. 底座前置解耦** | **最小结构性解耦**：先补核心 `Provider/ProviderMember` + `Conversation.scopeKey`、`ChatApp` 壳层与 `bootstrap`、`core/llm` + `core/rag`、`core/media`、前端 ESLint 规则 | 确保 `scenes/rental` 真插件接入，不复制第二套 `ChatApp` 壳层 |
| **12. 向量与评测观测** | PG 标准 `Float[]` + 中文混合 RRF 检索（兼容 `embedded-postgres`，封装预留 `pgvector` 切换）+ 同步落地 `AgentTrace` 与离线 Eval | 本地零扩展开箱即跑，以真实数据量化 Token 成本与 RAG 召回质量 |
| **13. 分阶段节奏** | 模型统建 → **Phase 0** 最小解耦 → **Phase 1** 买卖看房 + 按天租房 + AI 对比核心闭环 → **Phase 2** 双态多商户 + 房源库勾选对比 + 商户工作台 + Eval → **Phase 3** 商户自助后台 + OSS 直传转码/审核 | 首期即一次跑通双业务与「先租后买」闭环，迭代风险最低 |

---

## 二、全局系统架构

延续本仓库「**AI 提议 + 人类确认 + 确定性代码执行**」铁律与单向依赖边界（`app/ → scenes/ → core/`、`components/ → core/protocol`）：

```mermaid
flowchart TB
  subgraph Entry["入口与双态解析"]
    E1["平台总入口 /rental?city=yintan"]
    E2["预设意图入口 /rental?mode=buy 或 mode=rent"]
    E3["商户私域码 /rental?p=providerId"]
    E4["商户工作台 /rental?m=orderId&t=sig 或 ?m=blocks"]
  end

  subgraph FE["前端通用壳层与场景 UI"]
    SHELL["通用 ChatApp 壳层（按 sceneId 注册配置）"]
    CARDS["rental 卡片渲染器（对比卡 / 详情卡 / 单实例视频播放 / 日历算价 / 看房时段 / 确认卡）"]
    DRAWER["轻量拦截房源库（极简筛选 + 勾选 2-3 套一键 AI 对比）"]
    MWORK["商户移动工作台（审单 + 线下锁档 RentalBlock）"]
  end

  subgraph API["Next.js Route Handlers"]
    BOOT["GET /api/scenes/[scene]/bootstrap"]
    CHAT["POST /api/chat（NDJSON 流式）"]
    RAPI["/api/rental/orders · /action · /blocks · /listings"]
    CRON["GET /api/cron/tick"]
  end

  subgraph CORE["src/core 通用底座"]
    PROV["Provider / ProviderMember 多商户与鉴权"]
    AGENT["agent 单体 v2 对话管线 + 确定性快车道 + 输出核验 + 降级"]
    LLM["core/llm 单例（chat + embed + 双档路由 + AgentTrace）"]
    RAG["core/rag 通用混合检索（Metadata + Cosine + Bigram RRF）"]
    MEDIA["core/media 统一图文与视频 CDN 地址封装"]
    WF["workflow 行锁状态机 + jobs SKIP LOCKED 队列"]
  end

  subgraph SCENE["src/scenes/rental 插件"]
    TOOLS["只读/草稿/提案工具（discoverProperties · compare · quote · propose）"]
    DOM["domain（pricing 阶梯算价 · availability · viewingSlots · order）"]
  end

  subgraph DB["PostgreSQL 单库"]
    T_GEO["共享主数据：City / District / Community + KnowledgeDoc/Chunk"]
    T_BIZ["商户隔离：Provider / Property / PropertyMedia / RentalUnit / ViewingStaff / Order / Block"]
    T_OBS["通用底座：Conversation(scopeKey) / Message / Job / AgentTrace / AuditLog / QuotaCounter"]
  end

  E1 & E2 & E3 --> SHELL
  E4 --> MWORK
  SHELL <--> DRAWER
  SHELL --> BOOT & CHAT & RAPI
  MWORK --> RAPI
  CHAT --> AGENT --> TOOLS
  TOOLS --> RAG & DOM & MEDIA
  AGENT --> LLM
  RAPI --> DOM --> WF
  DOM --> PROV
  CRON --> WF
  RAG --> T_GEO
  DOM --> T_BIZ
  AGENT & WF --> T_OBS
```

---

## 三、数据模型设计（共享地理 + 商户隔离 + 双 GIST 防撞）

### 3.1 核心实体关系

```mermaid
erDiagram
  Provider ||--o{ ProviderMember : "成员与角色"
  Provider ||--o{ ViewingStaff : "带看顾问(默认1人)"
  Provider ||--o{ Property : "隔离管理房源/房型"

  City ||--o{ District : "包含片区"
  District ||--o{ Community : "包含小区"
  Community ||--o{ Property : "硬外键关联"
  KnowledgeDoc ||--o{ KnowledgeChunk : "绑定 city/district/communityId"

  Property ||--o{ PropertyMedia : "多图与实拍视频(商户隔离)"
  Property ||--o{ RentalUnit : "物理套间(默认1:1)"
  RentalUnit ||--o{ RentalBlock : "线下手动占档"
  RentalUnit ||--o{ PropertyOrder : "STAY 租房档期"
  ViewingStaff ||--o{ PropertyOrder : "VIEWING 看房时段"
  Property ||--o{ PropertyOrder : "目标房源"
  User ||--o{ PropertyOrder : "发起预约/意向"
  PropertyOrder ||--o{ PropertyOrderEvent : "状态审计流水"
```

### 3.2 核心层新增与改造表（`src/core` 共用）

| 表名 | 关键字段与约束 | 设计说明 |
|---|---|---|
| `Provider` | `id`, `sceneId`, `cityId?`, `name`, `phone`, `wechatId`, `wecomWebhook`, `status`, `config` (JSON) | 跨场景统一商户主体（理发店后续可平滑桥接，租房/中介商户直接使用） |
| `ProviderMember` | `id`, `providerId`, `userId`, `openid?`, `role` (`OWNER` / `STAFF`), `active`, `@@unique([providerId, userId])` | 支持店长 + 员工多对多权限；权限校验永远先读资源取 `providerId` 再判成员归属 |
| `Conversation`（扩展） | `@@unique([userId, sceneId, scopeKey])`，`scopeKey` 默认 `"default"` | 私域态为 `"provider:<id>"`，平台聚合态为 `"city:<cityId>"`，彻底杜绝跨商户串草稿 |
| `KnowledgeDoc` | `id`, `sceneId`, `cityId?`, `districtId?`, `communityId?`, `slug`, `title`, `category`, `tags[]`, `contentHash` | 平台管理员治理的共享知识文档元数据，`sha256` 幂等增量入库 |
| `KnowledgeChunk` | `id`, `docId`, `sceneId`, `cityId?`, `districtId?`, `communityId?`, `heading`, `content`, `tags[]`, `embedding` (`Float[]`) | 知识切片与向量；`sceneId` 与 `cityId` 在工具闭包层强制注入 |
| `QuotaCounter` | `key` (`@id`), `count`, `expiresAt` | 跨 Serverless 实例的 PG 原子计数表，承载分钟级限流与日级 AI 配额熔断 |
| `AgentTrace` | `id`, `requestId`, `conversationId`, `sceneId`, `scopeKey`, `providerId?`, `channel`, `model?`, `toolRounds`, `toolCalls` (JSON), `promptTokens`, `cachedTokens`, `completionTokens`, `costMicroCny`, `ragTopScore?`, `factCheckMismatch`, `ttftMs?`, `totalMs`, `ok`, `fallbackReason?`, `createdAt` | 全链路成本、延迟与质量账本，支撑 Token 降本分析与异常排查 |
| `AuditLog` | `id`, `providerId?`, `actorId?`, `actorRole`, `action`, `targetType`, `targetId`, `result`, `diff?`, `ip?`, `createdAt` | 跨商户越权试探、明文手机号查看、改价、手动占档等敏感操作审计 |

### 3.3 房产场景业务表（`src/scenes/rental`）

| 表名 | 关键字段 | 设计说明 |
|---|---|---|
| `City` / `District` / `Community` | `City(id, name)`；`District(id, cityId, name, summary, tags[])`；`Community(id, cityId, districtId, name, aliases[], lat, lng, hasCentralHeating, beachDistanceM, buildYear, elevatorNote, coverPosterKey?, sharedMedia (JSON), tags[])` | **同城共享**标准地理主表；硬属性支撑精准筛选，`aliases` 解决口语别名对齐；`sharedMedia` 预留由**平台管理员**统一维护的小区实拍短视频与航拍图（一期仅预留字段，聚焦商户房源自身媒体） |
| `ViewingStaff` | `id`, `providerId`, `memberId?`, `name`, `openHours` (JSON), `active` | 商户带看人/置业顾问（默认自动建 1 名），对齐理发 `Stylist` 模式 |
| `Property` | `id`, `providerId`, `cityId`, `districtId`, `communityId`, `title`, `subtitle`, `layout`, `bedrooms`, `areaSqm`, `floorInfo`, `hasElevator`, `orientation`, `seaView`, `maxGuests`, `amenities[]`, `highlights[]`, `description`, `coverPosterKey`, `hasVideo`, `primaryVideoDurationSec?`, `descriptionEmbedding` (`Float[]`), `saleEnabled`, `saleConfig` (JSON), `rentEnabled`, `rentConfig` (JSON), `active` | **商户隔离**的房源/房型档案；支持纯售、纯租或「租售同推」；`hasVideo` 冗余位支撑索引级筛选；`descriptionEmbedding` 融合房源描述与视频摘要（绝不含价格/空档） |
| `PropertyMedia` | `id`, `providerId`, `propertyId`, `type` (`IMAGE` / `VIDEO`), `roomTag` (`cover`/`living`/`bedroom`/`kitchen`/`balcony_seaview`/`walkthrough` 等), `storageKey`, `posterKey?`, `hlsUrl?`, `durationSec?`, `width?`, `height?`, `caption?`, `aiSummary?`, `moderationStatus` (`PENDING`/`APPROVED`/`REJECTED`), `sort` | **一期核心媒体资产表**（商户隔离）：统一承接每套房的多图与实拍视频；视频强制配 `posterKey` 首帧封面；`caption` 与异步提炼的 `aiSummary` 是视频参与语义搜索的桥梁 |
| `RentalUnit` | `id`, `propertyId`, `unitLabel`, `active` | 物理套间；一房一源自动建 1 条默认记录，同房型多套旅居房按实际套数新增 |
| `RentalBlock` | `id`, `providerId`, `unitId`, `startDate` (`@db.Date`), `endDate` (`@db.Date`), `reason`, `createdAt` | 商户手动录制的线下已租/自住锁档，区间左闭右开 `[startDate, endDate)` |
| `PropertyOrder` | `id`, `orderNo`, `kind` (`VIEWING` / `STAY`), `intent` (`SALE` / `RENT`), `status`, `userId`, `providerId`, `propertyId`, `extraPropertyIds` (`String[]`), `staffId?`, `viewingMode?` (`IN_PERSON` / `VIDEO`), `startAt?` (`Timestamptz`), `endAt?` (`Timestamptz`), `unitId?`, `checkIn?` (`@db.Date`), `checkOut?` (`@db.Date`), `guests`, `estPriceCents?`, `priceBreakdown` (JSON), `remark`, `idempotencyKey` (`@unique`) | 统一订单表承载「买卖看房」「租前看房」「按天租房」 |
| `PropertyOrderEvent` | `id`, `orderId`, `fromStatus`, `toStatus`, `actor`, `note`, `createdAt` | 状态机全量审计流水 |

### 3.4 数据库层双 GIST 排他防撞约束

```sql
-- 1. 看房防撞：同一带看人（ViewingStaff）在同一时间槽 [startAt, endAt) 绝不撞单
ALTER TABLE "PropertyOrder" ADD CONSTRAINT "property_viewing_no_overlap"
  EXCLUDE USING gist ("staffId" WITH =, tstzrange("startAt", "endAt", '[)') WITH &&)
  WHERE ("kind" = 'VIEWING' AND "status" IN ('PENDING', 'CONFIRMED'));

-- 2. 租房防重租：同一物理套间（RentalUnit）在入住日期区间 [checkIn, checkOut) 绝不重叠
-- 左闭右开 [) 天然允许 8月10日退房 与 8月10日入住 无缝衔接
ALTER TABLE "PropertyOrder" ADD CONSTRAINT "property_stay_no_overlap"
  EXCLUDE USING gist ("unitId" WITH =, daterange("checkIn", "checkOut", '[)') WITH &&)
  WHERE ("kind" = 'STAY' AND "status" IN ('PENDING', 'CONFIRMED', 'CHECKED_IN'));
```

---

## 四、两层混合检索与「一问即对比」AI 引擎

### 4.1 软硬分离与两层检索流水线

```mermaid
flowchart LR
  Q["用户模糊自然语言提问"] --> DISC["复合工具 discoverProperties"]
  DISC --> L1["层 1：共享 RAG 混合检索"]
  L1 -->|"cityId 强制过滤 + 余弦 0.65 + 中文二元关键词 0.35 RRF"| CIDS["召回 Top-4 小区/配套切片 + 候选 communityIds"]

  DISC --> L2["层 2：商户房源硬过滤 SQL"]
  CIDS --> L2
  L2 -->|"强制条件：cityId + 私域 providerId + 买/租开关 + 实时空档/预算/户型/hasVideo"| CAND["确定性候选房源集合"]

  CAND --> RERANK["轻量语义重排（查询向量 vs Property.descriptionEmbedding）"]
  RERANK --> QUOTE["确定性算价引擎（按天累计基准价 × 天数折扣）"]
  QUOTE --> CARD["直推前端：property_comparison 对比卡 + RAG 来源依据"]
  QUOTE --> LLM["仅回传压缩摘要（每套 <= 80 tokens）给 LLM 生成适配点评"]
```

### 4.2 工具清单与单轮压降设计

`src/scenes/rental/tools.ts` 严格遵守 `ToolKind = "read" | "draft" | "propose"`（零业务写库工具，`read` 可安全并发；完整运行时优化细节见 [RENTAL_SINGLE_AGENT_V2.md](./RENTAL_SINGLE_AGENT_V2.md)）：

| 工具名 | 类型 | 核心职责 | 产出卡片 |
|---|---|---|---|
| `searchGeoKnowledge` | `read` | 纯咨询城市/片区/小区配套、气候、交通、医院、买菜与避坑攻略（带来源溯源，无资料明确拒答） | `knowledge_sources`（通用引用卡） |
| `discoverProperties` | `read` | **核心复合发现工具**：1 次调用串联「共享小区 RAG → SQL 硬过滤（含私域隔离/空档/预算/`hasVideo`）→ 房源向量重排（含视频摘要）→ 确定性算价」，零结果自动柔性松绑，直接输出 Top 2–3 套对比结果 | `property_comparison`（横向对比卡，含视频时长角标） |
| `compareProperties` | `read` | 针对用户点选或房源库勾选的 2–3 套指定 `propertyIds`，聚合硬参数、实时报价、视频亮点与所属小区 RAG 亮点 | `property_comparison`（定向深度对比卡） |
| `getPropertyDetail` | `read` | 查看单套房完整多图与实拍视频（按需播放）、设施、水电政策、买卖/租赁条款与所属小区标签 | `property_detail`（图文与视频详情卡） |
| `checkViewingSlots` | `read` | 查询某套房对应商户带看人的可约看房时间槽（自动检测该房当日是否有在租客，必要时提示视频看房） | `viewing_slot_picker`（看房时段选择卡） |
| `checkStayCalendarAndQuote` | `read` | 查询某套房可租套间的真实空房月历（合并 `STAY` 订单与 `RentalBlock`），并给出逐日累加与阶梯折扣明细 | `stay_calendar_quote`（按天选档算价卡） |
| `updateRentalState` | `draft` | 持久化分层工作记忆（持久偏好 `preferences`、当前对比集 `explore`、看房/订档草稿 `orderDraft`） | — |
| `preparePropertyOrder` | `propose` | 终态校验档期/时段并签发 15 分钟有效 HMAC `rental:proposal` 令牌（锁死商户、房源、日期/时段、估算总价） | `rental_confirm`（预约/意向确认卡 + 短信绑手机） |
| `getMyPropertyOrders` | `read` | 查询用户进行中与历史看房/租房申请状态 | `rental_order_status`（电子凭证卡） |

### 4.3 Token 成本四重控制机制

1. **复合工具缩减循环轮次**：常规模糊选房经 `discoverProperties` 压成 **1 次 tool_call + 1 次总结输出**，消除「先查小区 → 再查房 → 再算价」3 轮循环重复灌入历史 Prompt 的开销。
2. **静态前缀吃缓存 + 视图与推理分离**：固定工具顺序与规则前缀置顶稳定命中 Prompt Cache；多图/视频 URL、日历矩阵、价格日明细与 HMAC Token 直推前端卡片，给 LLM 的 `result` 仅保留紧凑 JSON（单套房 ≤ 80 tokens，RAG 切片每段 ≤ 300 字）。
3. **双通道 0-Token 高频操作 + 双档模型路由**：对比卡微调胶囊、翻看图文、日历算价、看房时段选择全部走 `runSceneAction`（0 Token）；自由文本按复杂度在 `qwen-turbo` / `qwen-plus` 间自动路由（快模型工具连续出错自动升档）。
4. **参数护栏、异步摘要与配额熔断**：统一设置 `stream_options: { include_usage: true }`、`temperature: 0.3`、`max_tokens: 450`，启用异步 `Conversation.summary` 裁剪长历史，由 PG `QuotaCounter` 实现单用户/单商户日配额静默降级封顶。

---

## 五、双业务确定性交易引擎

### 5.1 租房按天算价与阶梯折扣配置（`Property.rentConfig`）

```json
{
  "minStayDays": 2,
  "depositCents": 100000,
  "utilityNote": "7天内短住包水电；7天以上水电燃气按民用表自理，物业费房东承担",
  "baseDailyCents": 15000,
  "seasonalDailyRates": [
    { "name": "暑期旺季", "months": [7, 8], "dailyCents": 26000 },
    { "name": "冬季淡季", "months": [11, 12, 1, 2, 3, 4], "dailyCents": 10000 }
  ],
  "specialDateRates": [
    { "name": "国庆假期", "start": "2026-10-01", "end": "2026-10-08", "dailyCents": 30000 }
  ],
  "durationDiscounts": [
    { "minDays": 7, "rate": 0.90, "label": "周租 7 天起 9 折" },
    { "minDays": 30, "rate": 0.72, "label": "月租 30 天起 7.2 折" },
    { "minDays": 90, "rate": 0.62, "label": "季租 90 天起 6.2 折" }
  ]
}
```

确定性算价算法（`src/scenes/rental/domain/pricing.ts`）：
- 逐日遍历 `d ∈ [checkIn, checkOut)`，优先级：`specialDateRates` > `seasonalDailyRates` > `baseDailyCents`，累加得到原价 `subtotalCents`；
- 按总天数 `days` 匹配 `durationDiscounts` 中满足 `days >= minDays` 的最高档位折扣率 `rate`（未命中为 `1.0`）；
- `estPriceCents = Math.round(subtotalCents * rate)`，返回逐档汇总明细、折后日均价、节省金额、押金与水电说明，并注明「最终费用以商户确认为准」。

### 5.2 统一订单状态机（`VIEWING` 与 `STAY`）

```mermaid
stateDiagram-v2
  [*] --> PENDING: 用户点确认提交（验签 proposal 令牌 + 绑手机）
  PENDING --> CONFIRMED: 商户确认（VIEWING 锁时段 / STAY 锁套间日历）
  PENDING --> REJECTED: 商户婉拒（释放占用）
  PENDING --> EXPIRED: 超时未确认自动过期（看房 2h / 租房 12h）
  PENDING --> CANCELLED: 用户主动取消

  CONFIRMED --> CHECKED_IN: 商户标记签约入住（仅 STAY）
  CONFIRMED --> COMPLETED: 看房完成（VIEWING，结束 +2h 自动完成）
  CONFIRMED --> CANCELLED: 用户取消或商户协商解约释档

  CHECKED_IN --> COMPLETED: 商户标记退房 / 退房次日自动完成
  COMPLETED --> [*]: 对话触发轻量评价（看房完成支持一键转租房或复看）
```

---

## 六、多图与实拍视频统一架构、搜索联动与性能设计

房产与旅居场景中，15–90 秒的全屋走拍/阳台海景实拍视频比纯图片更能建立信任、降低线下无效看房率；但视频处理不当会直接引发 **微信 H5 卡顿、CDN 流量费飙升、搜索孤岛与 Token 浪费**。设计坚持**「统一资产表 + 写入期提炼语义 + 查询期纯文本向量 + 播放期极简按需加载」**四条铁律。

### 6.1 写入期提炼 vs 查询期极速检索（视频如何参与搜索与 AI 对比）

```mermaid
flowchart LR
  subgraph Ingest["写入与异步治理期（离线 / 异步 Job，不阻塞用户）"]
    UP["商户直传 OSS（STS 临时签名，不经 Next.js 服务端）"] --> JOB["异步 Job：rental.process_media"]
    JOB --> T1["转码 720p H.264 faststart + 自动抽首帧 WebP poster"]
    JOB --> T2["内容安全审核（图片/视频截帧）"]
    JOB --> T3["语义提炼：Phase 1-2 人工/视频号文案 caption；Phase 3 可选低成本离线 ASR 音频转文本"]
    T1 & T2 & T3 --> PM[("PropertyMedia（APPROVED）")]
    PM -->|"同步更新冗余位与单向量"| PROP[("Property.hasVideo + descriptionEmbedding")]
  end

  subgraph Query["用户查询期（0 实时视频推理，毫秒响应）"]
    UQ["用户提问：有没有有电梯、带海景视频的两居？"] --> SQL["SQL 索引硬过滤：hasVideo=true / roomTag"]
    SQL --> VEC["房源单向量重排（已融合视频口述与亮点摘要）"]
    VEC --> UI["对比卡只下发 WebP poster + ▶ 0:45 徽标（无 video 标签）"]
    VEC --> LLM["给 LLM 仅传 20 tokens 摘要：hasVideo/时长/一句亮点"]
  end

  PROP --> SQL
```

- **在线零多模态依赖（纯文本模型即可完成全部视频搜索与推荐）**：在线对话模型（如 `qwen3.8-flash` / `qwen-plus`）**完全不需要具备视频多模态理解能力**，也不产生任何视觉/视频 Token 成本；
- **硬筛选**：通过 `Property.hasVideo` 冗余布尔位（增删视频时事务同步更新）与 `PropertyMedia.roomTag`（`walkthrough` 全屋走拍、`balcony_seaview` 海景、`kitchen`、`living`），实现索引级毫秒筛选“仅看有实拍视频房源”；
- **软语义融合**：Phase 1–2 直接把商户录入的 `caption`（可直接复用发视频号时的文案）拼入纯文本 `Property.descriptionEmbedding` 即可支持语义搜索并带出视频；Phase 3 若需进一步检索视频里未写进文案的口播细节，仅需在异步入库任务中对音轨做极低价的**离线语音转文字（ASR，如 Paraformer）**写入 `aiSummary` 再刷新文本向量（房产走拍核心增量信息在口播，成本远低于视频多模态 VL）；
- **无录播视频的智能衔接**：用户想看某套房视频但 `hasVideo=false` 时，AI 不生硬回复“没有视频”，而是顺势引导预约 **30 分钟微信视频实时带看**（直接复用 `VIEWING + VIDEO` 流程）；
- **共享小区媒体权限与分期**：共享 `Community.sharedMedia` 仅由**平台管理员角色**统一维护小区航拍、海滩/早市实拍短视频，同城多商户共享展示；**一期聚焦商户隔离的 `PropertyMedia`（房产多图与实拍视频）**，小区共享媒体预留扩展字段至后续阶段启用。

### 6.2 微信 H5 渲染、存储与带宽性能防爆规范

| 风险点 | 架构级硬约束 |
|---|---|
| **对话流/对比卡内存暴涨与卡顿** | ① 对比卡、房源库列表、历史对话气泡**严禁渲染 `<video>` 标签**，一律只渲染 OSS WebP 缩略封面（`w=360`）+ 左上角 `▶ 0:45` 徽标；② 全页采用**全局单实例播放器（Singleton Lightbox）**，同一时刻全页面最多仅挂载 1 个 `<video>`，关闭或切走立即暂停销毁；③ 图片沿用 [images.ts](../src/core/images.ts) 分级缩放（列表 `w=360` / 详情 `w=750` / 放大 `w=1440` + WebP + `loading="lazy"`）并写入 `width/height` 防 CLS 抖动 |
| **视频首帧慢、拖进度条卡顿** | 强制 15–90 秒短视频规范：**720p H.264/AAC、码率 1.5–2.5Mbps（60 秒约 10–15MB）、开启 `faststart`（`moov` 元数据前置）**支持 HTTP Range 分片秒开；Phase 3 大流量/长视频可平滑填充 `PropertyMedia.hlsUrl` 切阿里云 VOD/HLS 自适应码率 |
| **服务器带宽与 Serverless 限制** | **严禁经过 Next.js 服务器代理图片或视频流量**。下载全走阿里云 OSS + CDN（长缓存 `max-age=31536000, immutable`）；上传全走浏览器**直传 OSS（服务端只签发临时 STS/PostPolicy）**，彻底规避 Vercel 4.5MB 请求体限制 |
| **CDN 盗链与流量费防爆** | ① **严禁自动播放（`autoplay=false`）且强制 `preload="none"`**，必须用户主动点击才拉取视频流；② CDN 配置 Referer 防盗链 + Phase 2/3 开启 URL 限时鉴权签名 + 单 IP 频控 |
| **微信内置浏览器播放劫持** | 统一附加 `playsInline`、`webkit-playsinline`、`x5-video-player-type="h5-page"`，并在播放器浮层底部常驻【预约看房】【查空房算价】转化按钮，实现「看完视频零跳转直接下单」 |

### 6.3 微信视频号素材同步与商户极速录房方案（Phase 3 / 3+）

**技术前提**：微信视频号官方 API 目前仅开放直播、橱窗、留资与罗盘数据，**不提供“发完短视频自动回调并下载原视频/图片”的官方服务端接口**，且 H5 页面无法直接内嵌播放加密的视频号视频流；同时为规避封号与维护黑洞，严禁使用微信客户端 Hook 或抓包爬虫。

围绕“**简单、可靠、好用**”三个指标，对比并采用**「后端一套接口、前端分主次双入口」**的务实策略：

| 维度 | 方案 B：微信 H5「相册直传 + 粘贴文案 AI 成稿」（**主力标配 · Phase 3**） | 方案 A：PC 浏览器插件「视频号助手一键双发」（**高频增强 · Phase 3+**） |
|---|---|---|
| **适用商户** | **全体商户**（特别是 80% 直接用手机拍、手机发视频号的本地房东/小中介） | 习惯在电脑剪辑并通过网页版视频号助手（`channels.weixin.qq.com`）批量发布的中介/MCN 门店 |
| **操作流** | 发完视频号 → 打开服务号【极速录房】→ 选相册最新视频/照片直传 OSS + 粘贴刚才的文案 → AI 自动抽字段填表并生成 `caption` → 核对价格点【上架】 | 在电脑视频号助手选好本地视频/封面/文案，勾选插件注入的 `☑ 同步到工作台`，点击视频号【发表】时插件直接把**刚选中的本地原始文件与文案**直传 OSS 并自动生成工作台房源草稿 |
| **实现与维护复杂度** | **最简单**：直接复用 Phase 3 商家工作台的 STS 直传与 1 个纯文本 LLM 抽字段接口，零独立客户端、零插件分发成本 | **中等**：需独立维护 Manifest V3 Chrome/Edge 扩展（约 300–400 行）及安装指引；复用方案 B 完全同一套后端 API |
| **可靠性** | **极高（100% 自主可控）**：不依赖任何第三方网页 DOM，手机/电脑全端通用，永不因外部改版失效 | **中高**：合规读取本地 `File`（无画质损失、无水印、无封号风险），但视频号助手前端改版时需微调 DOM 监听选择器 |
| **落地结论** | **Phase 3 必做主方案**（最简单可靠，覆盖全量商家） | **Phase 3+ 按需叠加**（有高频电脑端发片门店时即插即用，零后端返工） |

> [!TIP]
> **远期小程序红利**：若后续扩展轻量微信小程序承接页，可直接接入微信官方 `<channel-video>` 组件，商家仅需关联视频号 `feedId` 即可借用微信 CDN 原生播放视频号内容，进一步节省 OSS 存储与视频 CDN 带宽成本。

---

## 七、分阶段实施路线图

| 阶段 | 核心目标 | 关键交付项 | 验收标准 |
|---|---|---|---|
| **Phase 0：最小平台底座解耦** | 打通真正的多场景与多商户骨架，防止复制第二套 `ChatApp` | ① 新增核心 `Provider` / `ProviderMember`、`QuotaCounter`、`AgentTrace`、`AuditLog` 与 `Conversation.scopeKey` 迁移；② 抽出前端 `SceneClientConfig` 与 `/api/scenes/[scene]/bootstrap`，去理发化 `ChatApp` 壳层；③ 升级单体 Agent v2 运行时（`read/draft/propose` 并发调度、静态前缀缓存 + 尾部阶段提示、终轮 `tool_choice:"none"`、V5a 输出事实核验、`status/reset` 流与 `context.ts` 预算）；④ 新增 `core/llm`（单例 chat/embed + 双档路由）、`core/rag`（Markdown 切分、sha256 增量、`Float[]` + 中文二元 RRF 混合检索，支持 mock 降级）与 `core/media.ts`；⑤ 补齐 `components/**` 禁止直连场景内部的 ESLint 规则 | 理发场景现有 `typecheck`、`lint`、`test:scene`、`test:ui`、`smoke` 全绿不回归；`core/rag` 混合检索、V5a 核验与 mock 降级单测通过 |
| **Phase 1：数据统建 + 双业务核心闭环** | 一次性落定共享地理 + 商户隔离 + 统一媒体模型，跑通「买卖看房 + 按天租房 + AI 模糊对比」完整对话交易流 | ① 迁移新增 `City / District / Community`（预留 `sharedMedia`）、`ViewingStaff`、`Property / PropertyMedia / RentalUnit / RentalBlock`、`PropertyOrder / Event` 与双 GIST 排他约束；② 准备首批城市/片区/小区 RAG 知识库与多商户示例房源（含纯售、纯租、租售双挂与带房源实拍视频示例）及同步脚本 `kb:sync`；③ 实现 `pricing.ts`（日基准价+阶梯折扣）、`availability.ts`、`viewing.ts`、`order.ts`、`workflow.ts`、`handlers.ts`；④ 实现 `scenes/rental` 全部只读/草稿/提案工具（含 `discoverProperties` 复合对比、`hasVideo` 过滤与视频 `caption` 融入房源向量）、增强降级引擎、核心卡片（含封面徽标与全局单实例轻量播放器）与 `/rental` 入口（支持 `?mode=buy/rent`） | 单测覆盖：跨季按天阶梯算价、看房并发防撞 409、租房套间防重租 409、`RentalBlock` 生效、V5a 价格数字核验；实测一句模糊需求单轮出对比卡（含视频角标按需播放）并跑通「预约看房」与「按天订档」双闭环 |
| **Phase 2：多商户双态 + 房源库对比 + 商户工作台 + 评测** | 完善多商户业务闭环、增强浏览对比体验并建立质量与成本量化门禁 | ① 联调「同城聚合态 vs `?p=providerId` 单商户私域态」跨商户隔离与越权 403 测试；② 上线轻量拦截房源库 `/rental/listings`（买/租、片区、「仅看有视频」极简筛选 + 勾选 2–3 套一键【AI 帮我对比】回对话）；③ 上线商户移动工作台（`/rental?m=...` 审批看房/租房单 + `/rental?m=blocks` 手动录入/释放线下占档）与极简内部管理录入工具（含房源多图/视频 key 与 `caption` 录入自动重算向量）；④ 落地离线评测集 `scripts/eval-rental.ts`（30–40 条含小区 RAG 召回、视频筛选与无视频引导、防幻觉拒答、买卖/租房意图分流、对比工具命中与 `AgentTrace` 单轮 Token 报表） | 跨商户私域隔离与越权测试全绿；离线 Eval 产出基线召回率、工具准确率、零价格矛盾率与单轮平均 Token 报告；真机微信内置浏览器流畅验证图文/视频播放与双态端到端冒烟 |
| **Phase 3：商户自助化与规模化演进** | 从试点迈向数十家多商户自助运营与生产高可用 | ① 商户自助后台（房源/房型/套间/顾问排班/基准价与折扣配置 CRUD）+ **主力标配「微信 H5 手机极速录房」**（相册直传 OSS STS + 粘贴视频号文案经纯文本 LLM 自动抽字段生成房源草稿）；② 上线异步 `rental.process_media` 任务流：阿里云视频转码（720p `faststart` / 按需 HLS）+ 自动抽首帧 WebP 封面 + 阿里云图片/视频内容安全审核 + 可选低成本离线 ASR 音轨转写 `aiSummary` 刷新房源文本向量；③ **Phase 3+ 按需扩展**：面向电脑端高频发片门店提供 Chrome/Edge 视频号助手同步扩展（直接复用同一套 STS 直传与 AI 成稿接口）；④ 启用平台管理员维护的共享小区媒体（`Community.sharedMedia`）与小区知识审核后台；⑤ 按量平滑替换 `core/rag/search.ts` 底层为 `pgvector` HNSW 索引、补齐 CDN 限时签名防盗链、跨实例限流/生产自检与监控告警 | 商户无需开发人员介入即可自助上传带图/视频房源并自动转码过审生效；内容安全拦截生效；大样本切片下检索延迟稳定 `< 20ms` |

---

## 八、目录演进预览

```text
knowledge/
└── rental/<cityId>/              # 平台管理员治理的共享城市/片区/小区/配套 Markdown 知识库
scripts/
├── kb-sync.ts                    # sha256 增量切片 + embedding + 事务入库
└── eval-rental.ts                # Phase 2：RAG 召回 + 对比工具 + 视频引导 + Token 成本评测集
src/
├── core/
│   ├── llm/                      # chat / embed 单例 + 双档路由 + AgentTrace 统计
│   ├── rag/                      # chunk / ingest / search（Float[]+RRF，预留 pgvector）
│   ├── agent/                    # chat · runner(v2) · context(预算/摘要) · verify(V5a) · tool
│   ├── media.ts                  # 统一图片分级缩放 + 视频/封面 CDN URL 封装（兼容原 images.ts）
│   ├── provider.ts               # Provider / ProviderMember 统一多商户鉴权
│   └── ...                       # 现有 scene / workflow / jobs / tokens
├── scenes/
│   ├── haircut/                  # 零业务侵入，接入统一 SceneClientConfig
│   └── rental/                   # 统一买卖看房 + 按天租房场景插件
│       ├── index.ts  cards.ts  prompt.ts  tools.ts  fallback.ts  workflow.ts
│       ├── domain/               # pricing · availability · viewing · discovery · media · order · tokens · handlers
│       └── ui/                   # 对比卡 · 详情卡 · 单实例视频播放器 · 日历算价 · 看房时段 · 确认卡 · 商户工作台 · 拦截房源库
└── app/
    ├── rental/                   # /rental 主对话页 + /rental/listings 轻量拦截房源库
    └── api/
        ├── scenes/[scene]/bootstrap/route.ts
        └── rental/               # listings · orders · orders/[id]/action · blocks · media(Phase 3 STS)
```
