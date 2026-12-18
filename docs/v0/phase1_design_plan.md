# Phase 1 详细分析与修改设计方案（数据统建 + `scenes/rental` 买卖看房 / 按天租房 / AI 对比闭环）

> **设计基线**：[RENTAL_VIEWING_DESIGN.md](file:///home/antigravity/StevenJiang2015/yintan-barber/docs/RENTAL_VIEWING_DESIGN.md)（第三–八节）、[RENTAL_SINGLE_AGENT_V2.md](file:///home/antigravity/StevenJiang2015/yintan-barber/docs/RENTAL_SINGLE_AGENT_V2.md) 与已落地的 Phase 0 平台底座（commit `54a3124`）。
> **工程准则**：**高质量、简单、可靠、易修改维护**——严格遵守单向依赖边界（`app/ → scenes/ → core/`、`components/ → core/cards + scenes/ui`），零理发回归，所有价格与档期 100% 由确定性代码计算并经 V5a 事实账本核验。

---

## 一、已对齐的 5 项核心决策

| # | 决策分支 | 已确认结论 |
|---|---|---|
| 1 | **数据模型与并发防撞** | `PropertyOrder`（看房 `tstzrange` + 租房 `daterange` 双 GIST 排他约束）与 `RentalBlock` 独立建表；订房与锁档事务内统一对目标 `RentalUnit` 执行 `SELECT ... FOR UPDATE` 行锁串行化，100% 杜绝 `STAY` 与 `RentalBlock` 并发竞态 |
| 2 | **示例种子、知识库与重排** | 保留 [prisma/seed.ts](file:///home/antigravity/StevenJiang2015/yintan-barber/prisma/seed.ts) 不动；新增独立幂等 `prisma/seed-rental.ts`（2 家演示商户、银滩 3 片区 4 小区、6 套纯售/纯租/租售双挂与带视频房源）+ `scripts/kb-sync.ts`（零依赖解析 `knowledge/rental/yintan/*.md` 头部元信息）；`discoverProperties` 房源重排复用余弦 + 中文 Bigram 混合打分，`mock` 模式无向量亦能按房源描述与视频 `caption` 精准重排 |
| 3 | **确定性交易规则边界** | 看房默认实地 `45min` / 视频 `30min`（未来 7 天 `09:00–18:00` 30 分钟步长）；目标房当日有在租客（`STAY CONFIRMED/CHECKED_IN`）时不硬锁死，而是显式提示并默认推荐 `VIDEO` 视频带看；按天租房支持 `minStayDays` 至 `180` 天，多套间自动分配首套空闲物理 `RentalUnit` |
| 4 | **前端卡片与视频播放器** | 在 `src/scenes/rental/ui/` 落地 6 张核心卡片（对比卡 / 详情卡 / 看房时段卡 / 按天日历算价卡 / 确认卡 / 凭证卡）+ 全局单实例 `MediaLightbox` 播放器（卡片仅渲 WebP 封面 + `▶ 时长` 角标，点击才挂唯一 `<video>` 且强制 `playsInline` / `x5-video-player-type="h5-page"` / `preload="none"`，底部常驻【预约看房】【查空房算价】，无 CDN 视频优雅降级展示封面与解说字幕） |
| 5 | **后端交易 API 与 Phase 2 衔接** | Phase 1 一次性落定 `POST /api/rental/orders`、`GET /api/rental/orders/[id]`、`POST /api/rental/orders/[id]/action`（含用户取消 + 商户确认/拒绝/入住/完成与 `assertProviderAccess` 鉴权）与 `rental` 异步超时/通知 `jobHandlers`，并在 `resolveScope` 直接支持 `?city=` / `?mode=buy\|rent` / `?p=providerId`，让 Phase 2 纯叠加房源库 UI、商户工作台 UI 与离线 Eval，零后端返工 |

---

## 二、目录演进与文件变更清单

对照设计基线的目录结构，Phase 1 新增（`+`）与修改（`~`）文件如下：

```text
knowledge/
└── rental/yintan/
    ├── overview.md                          (+) 银滩总览：气候、过冬集中供暖分布、交通与生活节奏
    ├── district-west.md                     (+) 西区攻略：早市、医院、公交、冬季常住口碑
    ├── district-mid.md                      (+) 中区攻略：福如东海、核心商圈与看海优势
    └── communities.md                       (+) 4 个标准小区档案（海景花园 / 阳光海岸 / 蔚蓝湾 / 悦海公馆）
prisma/
├── schema.prisma                            (~) 新增 10 张房产业务表 + 4 个枚举（含 Community.sharedMedia 预留）
├── migrations/<ts>_phase1_rental_scene/     (+) 建表 + 双 GIST 排他约束（viewing_no_overlap / stay_no_overlap）
└── seed-rental.ts                           (+) 幂等房产演示种子（2 商户、3 片区、4 小区、6 套房、媒体与套间）
scripts/
├── kb-sync.ts                               (+) 零依赖扫描 knowledge/ 增量同步 KnowledgeDoc/Chunk + 刷新房源向量
└── rental.test.ts                           (+) Phase 1 专项单测与 PG 并发集成测试（算价/防撞/锁档/RAG/工具/V5a）
package.json                                 (~) 新增 db:seed:rental / kb:sync / test:rental 脚本
src/
├── proxy.ts                                 (~) matcher 补充 "/rental" 与 "/rental/:path*"
├── scenes/
│   ├── index.ts                             (~) 注册 rentalScene
│   ├── cards.ts                             (~) 联合类型并入 RentalCard / RentalAction
│   ├── ui.ts                                (~) 注册 rentalCardRenderers 与 rentalClientConfig
│   └── rental/
│       ├── cards.ts                         (+) 场景常量、6 张卡片类型、三段分层 RentalSlots、Zod actionSchema
│       ├── prompt.ts                        (+) 静态前缀 + 尾部动态阶段提示（探索/对比/约看房/算价）与 RentalCtx
│       ├── tools.ts                         (+) 9 个工具（read/draft/propose，含 discoverProperties 复合微工作流）
│       ├── fallback.ts                      (+) 增强降级引擎（关键词 RAG + 对比 + 算价 + 确定性 runAction 0-Token 通道）
│       ├── workflow.ts                      (+) PropertyOrder 状态机（VIEWING/STAY 统一流转 + 事务内事件与 Outbox）
│       ├── index.ts                         (+) rentalScene 定义（resolveScope / bootstrap / tryFastPath / selectModelTier）
│       ├── domain/
│       │   ├── config.ts                    (+) saleConfig / rentConfig 类型与 Zod 校验 + UTC Date 纯函数
│       │   ├── pricing.ts                   (+) 确定性逐日算价引擎（specialDate > seasonal > base × 阶梯折扣）
│       │   ├── availability.ts              (+) 套间真实空房月历（合并 STAY + RentalBlock）与空闲套间分配
│       │   ├── viewing.ts                   (+) 带看人未来 7 天时段生成 + 在租客冲突检测
│       │   ├── discovery.ts                 (+) 两层混合检索（共享 RAG → SQL 硬过滤 → 房源描述/视频向量重排 + 柔性松绑）
│       │   ├── media.ts                     (+) PropertyMedia 视图拼装与视频摘要拼接（写入文本向量，查询零多模态）
│       │   ├── tokens.ts                    (+) rental:proposal（15min）/ rental:merchant（7d）带前缀签名令牌
│       │   ├── order.ts                     (+) 提案签发、下单提交（FOR UPDATE + 双 GIST 409 + 绑手机）、订单视图
│       │   └── handlers.ts                  (+) rental.notify / rental.expire_order / rental.auto_complete 异步任务处理器
│       └── ui/
│           ├── MediaLightbox.tsx            (+) 全局单实例视频/大图播放器（微信 H5 兼容 + 底部双 CTA + 无流降级）
│           ├── PropertyCards.tsx            (+) property_comparison 横向对比卡 + property_detail 图文视频详情卡
│           ├── PickerCards.tsx              (+) viewing_slot_picker 看房时段卡 + stay_calendar_quote 日历算价卡
│           ├── OrderCards.tsx               (+) rental_confirm 确认卡 + rental_order_status 电子凭证卡
│           ├── CardView.tsx                 (+) 编译期强类型校验的 rentalCardRenderers 映射
│           └── client.tsx                   (+) rentalClientConfig（双态顶栏、?mode/city/p 作用域解析、欢迎对比引导）
└── app/
    ├── rental/
    │   └── page.tsx                         (+) /rental 入口页（Suspense + <ChatApp sceneId="rental" />）
    └── api/rental/
        └── orders/
            ├── route.ts                     (+) POST 提交看房/租房意向单（验签 + 限流 + after(runDueJobs)）
            └── [id]/
                ├── route.ts                 (+) GET 查询单笔订单最新视图（用户本人或商户成员鉴权）
                └── action/route.ts          (+) POST 状态流转（cancel / confirm / reject / check_in / complete）
```

---

## 三、分模块详细设计

### 模块 1：数据模型与双 GIST 排他约束（`prisma/schema.prisma` + Migration）

#### 1.1 新增枚举与 10 张业务表（严守「共享地理 + 商户隔离」边界）

```prisma
enum PropertyMediaType {
  IMAGE
  VIDEO
}

enum MediaModerationStatus {
  PENDING
  APPROVED
  REJECTED
}

enum PropertyOrderKind {
  VIEWING
  STAY
}

enum PropertyOrderIntent {
  SALE
  RENT
}

enum ViewingMode {
  IN_PERSON
  VIDEO
}

enum PropertyOrderStatus {
  PENDING
  CONFIRMED
  CHECKED_IN
  COMPLETED
  REJECTED
  EXPIRED
  CANCELLED
}
```

关键表结构设计（全部位于 `【场景：房产看房与按天租房】` 段，不影响核心层与理发层）：

| 模型 | 核心字段与关系 | 关键约束 / 索引 |
|---|---|---|
| `City` | `id` (`"yintan"`), `name`, `active`, `districts[]`, `communities[]`, `properties[]` | 共享主表 |
| `District` | `id`, `cityId`, `name`, `summary`, `tags[]`, `sort` | `@@index([cityId, sort])` |
| `Community` | `id`, `cityId`, `districtId`, `name`, `aliases[]`, `lat`, `lng`, `hasCentralHeating`, `beachDistanceM`, `buildYear`, `elevatorNote`, `coverPosterKey?`, `sharedMedia Json @default("[]")`, `tags[]` | `@@index([cityId, districtId])`；`sharedMedia` 预留平台管理员维护 |
| `ViewingStaff` | `id`, `providerId` (FK → `Provider`), `memberId?`, `name`, `openHours Json`, `active` | `@@index([providerId, active])` |
| `Property` | `id`, `providerId` (FK → `Provider`), `cityId`, `districtId`, `communityId` (硬 FK → `Community`), `title`, `subtitle`, `layout`, `bedrooms`, `areaSqm`, `floorInfo`, `hasElevator`, `orientation`, `seaView`, `maxGuests`, `amenities[]`, `highlights[]`, `description`, `coverPosterKey`, `hasVideo`, `primaryVideoDurationSec?`, `descriptionEmbedding Float[] @default([])`, `saleEnabled`, `saleConfig Json?`, `rentEnabled`, `rentConfig Json?`, `active`, `sort` | `@@index([cityId, active, saleEnabled, rentEnabled])`、`@@index([providerId, active])`、`@@index([communityId])`、`@@index([hasVideo])`；**价格与档期绝不入 `descriptionEmbedding`** |
| `PropertyMedia` | `id`, `providerId`, `propertyId` (Cascade), `type`, `roomTag`, `storageKey`, `posterKey?`, `hlsUrl?`, `durationSec?`, `width?`, `height?`, `caption?`, `aiSummary?`, `moderationStatus @default(APPROVED)`, `sort` | `@@index([propertyId, moderationStatus, sort])` |
| `RentalUnit` | `id`, `propertyId` (Cascade), `unitLabel`, `active` | `@@index([propertyId, active])`；一房一源默认 1:1，同房型多套直接增行 |
| `RentalBlock` | `id`, `providerId`, `unitId` (Cascade), `startDate @db.Date`, `endDate @db.Date`, `reason`, `createdAt` | `@@index([unitId, startDate, endDate])`；区间左闭右开 `[startDate, endDate)` |
| `PropertyOrder` | `id`, `orderNo @unique`, `kind`, `intent`, `status @default(PENDING)`, `userId`, `providerId`, `propertyId`, `extraPropertyIds String[] @default([])`, `staffId?`, `viewingMode?`, `startAt? @db.Timestamptz(3)`, `endAt? @db.Timestamptz(3)`, `unitId?`, `checkIn? @db.Date`, `checkOut? @db.Date`, `guests @default(1)`, `estPriceCents?`, `priceBreakdown Json?`, `remark?`, `rejectReason?`, `idempotencyKey @unique`, `scopeKey @default("default")`, `createdAt`, `updatedAt` | `@@index([providerId, status, createdAt])`、`@@index([userId, status])`、`@@index([unitId, checkIn, checkOut])`、`@@index([staffId, startAt])`；`scopeKey` 保障状态流转事件精准写回原私域/聚合会话 |
| `PropertyOrderEvent` | `id`, `orderId` (Cascade), `fromStatus?`, `toStatus`, `actor`, `note?`, `createdAt` | `@@index([orderId])` |

#### 1.2 迁移 SQL 附加双 GIST 排他约束（写在 `migration.sql` 末尾）

```sql
-- 1. 看房防撞：同一带看人在同一时间槽 [startAt, endAt) 绝不撞单
ALTER TABLE "PropertyOrder" ADD CONSTRAINT "property_viewing_no_overlap"
  EXCLUDE USING gist ("staffId" WITH =, tstzrange("startAt", "endAt", '[)') WITH &&)
  WHERE ("kind" = 'VIEWING' AND "status" IN ('PENDING', 'CONFIRMED'));

-- 2. 租房防重租：同一物理套间在入住区间 [checkIn, checkOut) 绝不重叠（左闭右开允许同日退房/入住无缝衔接）
ALTER TABLE "PropertyOrder" ADD CONSTRAINT "property_stay_no_overlap"
  EXCLUDE USING gist ("unitId" WITH =, daterange("checkIn", "checkOut", '[)') WITH &&)
  WHERE ("kind" = 'STAY' AND "status" IN ('PENDING', 'CONFIRMED', 'CHECKED_IN'));
```

---

### 模块 2：确定性领域引擎（`src/scenes/rental/domain/`）

全部核心业务规则用纯函数 + 明确类型实现，AI 绝不心算价格、绝不自行判断空档：

1. **`config.ts`（配置校验与时区安全 Date 工具）**
   - `parseIsoDateUtc("YYYY-MM-DD")` / `formatIsoDateUtc(Date)` / `diffDays(checkIn, checkOut)`：所有 `@db.Date` 字段统一以 UTC 午夜构造与比较，杜绝跨时区差一天 bug。
   - Zod 定义 `SaleConfig`（`listPriceWan`、`unitPricePerSqm`、`propertyRights`、`taxNote`、`negotiable`）与 `RentConfig`（`minStayDays`、`depositCents`、`utilityNote`、`baseDailyCents`、`seasonalDailyRates`、`specialDateRates`、`durationDiscounts`）。

2. **`pricing.ts`（确定性按天算价引擎）**
   - 输入：`(rentConfig, checkIn, checkOut)`；校验 `checkIn < checkOut`、`days >= minStayDays`、`days <= 180`。
   - 逐日遍历 `d ∈ [checkIn, checkOut)`：优先级 `specialDateRates`（`start <= d <= end`） > `seasonalDailyRates`（月份命中） > `baseDailyCents`，合并同类档位输出清晰 `segments` 明细（如「冬季淡季 53 天 × ¥100 + 春节假期 7 天 × ¥220」）。
   - 匹配 `durationDiscounts` 中满足 `days >= minDays` 的最高档位折扣率 `rate`（未命中 `1.0`）。
   - 输出：`days`、`subtotalCents`、`discountRate`、`discountLabel`、`estPriceCents = Math.round(subtotalCents * rate)`、`avgDailyCents = Math.round(estPriceCents / days)`、`savedCents`、`depositCents`、`utilityNote`、`segments`，并生成 `facts: { amountsCents, discountLabels }` 供 **V5a 核验**！

3. **`availability.ts`（真实空房月历 + 套间分配）**
   - `getPropertyStayCalendar(propertyId, startDate, days = 45)`：一次性拉取该房源所有活跃 `RentalUnit` + 区间内的 `PropertyOrder(STAY, PENDING/CONFIRMED/CHECKED_IN)` + `RentalBlock`，逐日统计剩余可用套数，输出简洁月历视图与「最近可连住起止建议」。
   - `findAvailableUnit(tx, propertyId, checkIn, checkOut, lockUnits = false)`：
     - 下单提交（`lockUnits = true`）时，先执行 `SELECT id FROM "RentalUnit" WHERE "propertyId" = $1 AND "active" = true ORDER BY id FOR UPDATE` 行锁串行化，再排查无 `PropertyOrder(STAY)` 且无 `RentalBlock` 重叠的首套物理套间返回；全满抛 `fail(409, "stay_unavailable", ...)`。

4. **`viewing.ts`（带看时段生成 + 在租客冲突检测）**
   - 看房时长常量：`IN_PERSON = 45` 分钟、`VIDEO = 30` 分钟；未来 7 天按 `ViewingStaff.openHours`（默认 `09:00–18:00`）以 30 分钟步长生成候选槽位。
   - 自动检测 `hasActiveTenantOnDate(propertyId, date)`（查询该房源名下套间当日是否有活跃 `STAY` `CONFIRMED`/`CHECKED_IN` 订单）：
     - 若存在在租客，**不强行锁死**，而在卡片数据中返回 `occupiedNotice: "该房源当日有在住租客，建议优先预约 30 分钟微信视频带看，或改选其他日期"` 并将默认推荐模式设为 `"VIDEO"`。

5. **`discovery.ts`（两层混合检索 + 零结果柔性松绑）**
   - 严格执行 **V0 租户闭包隔离**：`cityId` 与私域 `scope.providerId` 由服务端上下文强制注入，绝不从工具参数读取。
   - 4 步单轮确定性流水线：
     1. **层 1 共享 RAG**：若存在 `geoQuery`（如“冬季供暖、买菜、医院”），调用 `searchKnowledge(geoQuery, { sceneId: "rental", cityId })`，召回 Top-4 小区/配套切片、命中的 `communityIds` 及引用出处（自动推 `knowledge_sources` 卡片，登记 `ragTopScore`）；
     2. **层 2 SQL 硬过滤**：`cityId` + 私域 `providerId`（若存在）+ `saleEnabled`/`rentEnabled` + 户型卧室数 + 预算上限 + `hasElevator` + `seaView` + `hasVideo` + （租房含日期时）真实空档校验；
     3. **零结果自动柔性松绑（Graceful Relaxation）**：若严格条件命中 0 套，按固定优先级自动尝试一次单维度松绑（① 入住日期顺延 ±3 天找最近空档 → ② 预算放宽 15% → ③ 放宽电梯/看海等次级硬条件），返回备选房源并明确附带 `relaxedReason`；
     4. **房源语义重排 + 确定性算价**：复用 `core/rag` 的 `cosineSimilarity`（0.65）+ `chineseBigrams`（0.35）对候选房源的 `descriptionEmbedding` + 描述 + 视频 `caption` 重排取 Top 2–3 套，租房直接调用 `pricing.ts` 精确算价，输出 `property_comparison` 卡片 + 压缩 LLM 摘要（每套 ≤ 80 tokens，含视频元信息约 20 tokens）+ V5a `facts` 账本。

6. **`order.ts` + `workflow.ts` + `handlers.ts`（Propose–Commit 与统一状态机）**
   - `tokens.ts`：签发 `rental:proposal`（15 分钟有效，锁死 `uid / scopeKey / kind / intent / providerId / propertyId / viewingMode / startAt / endAt / checkIn / checkOut / guests / estPriceCents`）与 `rental:merchant`（7 天有效，预留 Phase 2 商户工作台免登链接）。
   - `order.ts`：
     - `proposeViewingOrder` / `proposeStayOrder`：终态复核时段/档期并签发 `rental:proposal` 令牌；
     - `createPropertyOrder`：幂等检查 → 验签 `rental:proposal` 且校验 `uid` → 首次绑定手机号短信验证 → 事务内 `FOR UPDATE` 锁定 `RentalUnit`（租房）或选择空闲 `ViewingStaff`（看房）→ 写入 `PropertyOrder`（捕获 PG 排他约束错误码 `23P01` 转 `409`）→ 写入 `PropertyOrderEvent`、事务内 `appendEventForUser(..., scopeKey)` 与 Outbox `Job`（`rental.notify` + `rental.expire_order`：看房 2h / 租房 12h）。
   - `workflow.ts`：复用核心 `runWorkflowTransition`，完整支持状态表：
     - `cancel`（`PENDING`/`CONFIRMED` → `CANCELLED`，`user`/`merchant`）
     - `confirm`（`PENDING` → `CONFIRMED`，`merchant`；看房排 `rental.auto_complete` 于结束 +2h）
     - `reject`（`PENDING` → `REJECTED`，`merchant`）
     - `check_in`（`CONFIRMED` → `CHECKED_IN`，仅 `STAY` + `merchant`；排 `rental.auto_complete` 于退房次日）
     - `complete`（`CONFIRMED`[VIEWING] / `CHECKED_IN`[STAY] → `COMPLETED`，`merchant`/`system`）
     - `expire`（`PENDING` → `EXPIRED`，`system`）
     - 所有商户动作先读订单拿到 `order.providerId` 再调 `assertProviderAccess`（越权记 `AuditLog` + 403）。

---

### 模块 3：9 个单 Agent v2 工具与场景插件（`src/scenes/rental/`）

严格遵守 `ToolKind = "read" | "draft" | "propose"`（零写业务库工具）与 **V0 租户闭包隔离**：

| 工具名 | `kind` | 核心职责与返回卡片 |
|---|---|---|
| `searchGeoKnowledge` | `read` | 纯咨询城市/片区/小区配套（`grounded=false` 指令明确拒答禁编造）→ `knowledge_sources` |
| `discoverProperties` | `read` | **核心复合发现工具**：通过 `runtime.status()` 推送进度，1 轮串联 RAG + SQL 硬过滤 + 柔性松绑 + 向量重排 + 算价 → `property_comparison` (+ `knowledge_sources`) + 登记 V5a `facts` |
| `compareProperties` | `read` | 针对指定 2–3 套 `propertyIds`（缺省取 `slots.explore.activePropertyIds`）做定点深度对比 → `property_comparison` + `facts` |
| `getPropertyDetail` | `read` | 单套房完整多图与视频详情（含 `hasVideo=false` 时智能提示预约 30 分钟微信视频带看）→ `property_detail` + `facts` |
| `checkViewingSlots` | `read` | 查询带看人未来 7 天可约时段 + 在租客提示 → `viewing_slot_picker` |
| `checkStayCalendarAndQuote` | `read` | 查询房源真实空房月历 + 精确阶梯算价明细 → `stay_calendar_quote` + `facts` |
| `updateRentalState` | `draft` | 更新三段分层工作记忆：`preferences`（持久偏好）、`explore`（当前探索与对比集）、`orderDraft`（下单草稿；换房或租转买只清 `orderDraft`，**绝不丢 `preferences`**） |
| `preparePropertyOrder` | `propose` | 终态核验看房时段或租房档期，签发 15 分钟 `rental:proposal` → `rental_confirm` + `facts` |
| `getMyPropertyOrders` | `read` | 查询当前用户进行中与历史看房/租房单 → `rental_order_status` |

**`rentalScene` 关键 v2 钩子**：
- `resolveScope(raw)`：解析 `city`（默认 `"yintan"`）、`p`（私域 `providerId`）、`mode`（`"buy" | "rent"`）；`scopeKey = providerId ? "provider:<id>" : "city:<cityId>"`——私域与聚合态对话及草稿物理隔离！
- `buildPromptParts(ctx)`：静态 SOP 规则置顶稳定吃百炼 Prompt Cache，尾部拼入当前时间、当前作用域（同城聚合 / 指定私域商户）、三段 `slots` 与代码判定的当前阶段聚焦提示（`EXPLORE / COMPARE / SCHEDULE_VIEWING / QUOTE_STAY`）。
- `selectModelTier(ctx, text)`：短句简单补槽（如“改住 30 天”“两个人”“周六上午十点”）走 `"fast"`（`qwen-turbo`），模糊多维选房、对比、咨询推荐走 `"main"`（`qwen-plus`）。
- `tryFastPath` & `runAction`（0-Token 快车道）：对比卡底部微调胶囊（切买/租、改住 7/30/60 天、仅看有视频、看详情、约看房、查日历）、查看我的预约全部 0-Token 毫秒直出；`runFallback` 在 `mock` 或降级模式下也能直接调 `discoverProperties` / `pricing` / `viewing` 完整跑通选房、对比、看房与订档闭环！

---

### 模块 4：6 张核心卡片 + 全局单实例 `MediaLightbox` + `/rental` 入口

1. **`MediaLightbox.tsx`（严格遵守微信 H5 防爆规范）**
   - 整个页面仅在 `rentalClientConfig` 顶层或模块级状态挂载 **1 个** 播放器浮层；列表卡与对话气泡**严禁出现 `<video>` 标签**，仅渲染 `imagePresetUrl(posterKey, "thumb")`（360px WebP）+ `▶ 0:45` 角标。
   - 点击播放后挂载唯一 `<video playsInline webkit-playsinline="true" x5-video-player-type="h5-page" preload="none" controls>`，关闭浮层立即卸载销毁释放解码器内存。
   - 浮层底部常驻两个 0-Token 转化按钮：【预约看房】与【查空房算价】，实现「看完实拍零跳转直接下单」；当演示房源未配置真实视频 CDN 时，在浮层优雅展示高清封面 + 实拍解说字幕预览，不报错不裂屏。
2. **6 张核心卡片（全部在 `CardView.tsx` 编译期 `CardRendererMap<RentalCard>` 强类型检查）**
   - `property_comparison`：横向卡片对比（2–3 套并排/横滑、WebP 封面 + 视频时长角标 + 买/租精确价格与折扣标签 + 小区硬标签 + 商户角标 + 底部 0-Token 微调胶囊与单套操作按钮）。
   - `property_detail`：多图缩略横滑 + 实拍视频入口（无视频则展示「预约 30 分钟微信视频实时带看」引导）+ 户型/电梯/海景/供暖/水电政策 + 买/租双动作入口。
   - `viewing_slot_picker`：实地/视频带看切换 + 在租客提示横幅 + 未来 7 天日期切换 + 30 分钟时段网格 + 确认时段（0-Token `sendAction`）。
   - `stay_calendar_quote`：快捷入住天数（3 天 / 7 天 9 折 / 30 天 7.2 折 / 60 天）+ 起止日期选择 + 45 天实时可用性预览 + 逐档累加与省钱明细 + 【确认日期，生成意向单】。
   - `rental_confirm`：HMAC 提案确认卡（看房时间或入住起止+明细+押金水电说明）+ 首次短信绑手机 + 隐私勾选 → `POST /api/rental/orders`。
   - `rental_order_status`：看房/租房统一电子凭证卡（编号、状态色条、商户联系、会话刷新自动拉取最新状态、取消按钮）。
3. **入口路由与注册**
   - 新增 `src/app/rental/page.tsx`（`<Suspense fallback={<Splash />}><ChatApp sceneId="rental" /></Suspense>`），支持 `/rental`、`/rental?mode=buy`、`/rental?mode=rent`、`/rental?p=<providerId>`。
   - 更新 [src/proxy.ts](file:///home/antigravity/StevenJiang2015/yintan-barber/src/proxy.ts) 放行/覆盖 `/rental` 微信静默授权；在 [src/scenes/index.ts](file:///home/antigravity/StevenJiang2015/yintan-barber/src/scenes/index.ts)、[src/scenes/cards.ts](file:///home/antigravity/StevenJiang2015/yintan-barber/src/scenes/cards.ts)、[src/scenes/ui.ts](file:///home/antigravity/StevenJiang2015/yintan-barber/src/scenes/ui.ts) 各加一行完成插件接入。

---

### 模块 5：首批银滩示例数据与 `kb:sync`

- **`knowledge/rental/yintan/`**（4 篇结构化 Markdown）：覆盖银滩气候与集中供暖片区、西区买菜/早市/医院配套、中区海景与商圈、4 个标准小区硬属性与优缺点客观点评，每篇带极简 frontmatter（`cityId` / `districtId` / `communityId` / `title` / `category` / `tags`）。
- **`prisma/seed-rental.ts`**（幂等可重复执行）：
  - 2 家演示商户：`provider-yintan-haian`（银滩海岸旅居置业）、`provider-yintan-sunny`（阳光海居托管公寓），各配 1 名 `ViewingStaff`；
  - 1 城市（`yintan`）× 3 片区（西区 / 中区 / 东区）× 4 小区（海景花园[集中供暖+电梯+近早市]、阳光海岸[一线海景+集中供暖]、蔚蓝湾[亲民长租]、悦海公馆[精装托管公寓]）；
  - 6 套差异化示例房源：涵盖**纯售**（1 套）、**纯租**（2 套，其中 1 套配置 2 个物理 `RentalUnit` 验证多套间分配）、**租售双挂**（3 套），其中 4 套带 `VIDEO` 实拍媒体（含详细 `caption` 口播亮点与 `durationSec`），2 套无视频（用于验证「自动引导预约微信视频带看」）。
- **`scripts/kb-sync.ts`**（`npm run kb:sync`）：增量同步 `knowledge/rental/**/*.md` 到 `KnowledgeDoc/KnowledgeChunk`，并同步为所有 `Property` 拼接「描述 + 小区名 + 视频 `caption`」计算 `descriptionEmbedding`（`mock` 模式下平滑跳过向量写入，零报错）。

---

## 四、分步实施顺序与验收门禁

1. **Step 1（数据统建 + 双 GIST 迁移 + 种子与知识库）**：更新 `prisma/schema.prisma`、生成并附加双 GIST 排他约束执行迁移；创建 `knowledge/rental/yintan/*.md`、`prisma/seed-rental.ts` 与 `scripts/kb-sync.ts`，跑通 `db:seed:rental` 与 `kb:sync`。
2. **Step 2（确定性领域引擎）**：实现 `domain/` 下 `config`、`pricing`、`availability`、`viewing`、`media`、`discovery`、`tokens`、`order`、`workflow`、`handlers`。
3. **Step 3（`scenes/rental` 插件 + 9 工具 + 交易 API）**：实现 `cards.ts`、`prompt.ts`、`tools.ts`、`fallback.ts`、`index.ts` 与 `/api/rental/orders`、`/api/rental/orders/[id]`、`/api/rental/orders/[id]/action`，注册进 `src/scenes/index.ts`。
4. **Step 4（6 张核心卡片 + 单实例视频播放器 + `/rental` 入口）**：实现 `MediaLightbox.tsx`、`PropertyCards.tsx`、`PickerCards.tsx`、`OrderCards.tsx`、`CardView.tsx`、`client.tsx`、`app/rental/page.tsx` 与 `proxy.ts`，注册进 `src/scenes/cards.ts` 与 `src/scenes/ui.ts`。
5. **Step 5（Phase 1 专项测试 + 全量回归门禁）**：
   - 新增 `scripts/rental.test.ts` 覆盖：跨季/节假日按天阶梯算价、`discoverProperties`（RAG 联动 + `hasVideo` 过滤 + 视频 `caption` 语义重排 + 零结果柔性松绑 + 私域 `providerId` 强隔离）、在租客看房提示、V5a 价格/折扣核验、PG 真实并发（看房双并发 409、租房单套间双并发 409、多套间双并发均成功、同日退房/入住无缝衔接、`RentalBlock` 锁档拦截、跨商户越权 403 + `AuditLog`）；
   - 跑通全量验证门禁：`npm run typecheck`、`npm run lint`、`npm run test:scene`、`npm run test:agent`、`npm run test:ui`、`npm run test:phase0`、`npm run test:rental`、`npm run build` 与 `npm run smoke`（确认理发零回归，并额外冒烟实测 `/rental` 对话流、`/api/scenes/rental/bootstrap` 与下单闭环）。
