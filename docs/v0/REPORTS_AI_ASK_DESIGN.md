# 基础报表 + AI 问数：设计与开发计划

> 适用版本：门店标准版 ¥1,999（基础报表）/ 团队进阶版 ¥3,999（基础报表 + AI 问数；「旗舰版」名称预留给未来更高档位）
> 范围：仅 `rental` 场景；尽量复用现有的 `PropertyOrder`、`PropertyOrderEvent`、`RentalBlock`、`AgentTrace`、`AuditLog`、`QuotaCounter`、`plan.ts`、`cron/tick`
> 配套指标字典：[REPORTS_METRICS.md](file:///Users/stevenjiang2020/Projects/yintan-barber/docs/REPORTS_METRICS.md)（M0 定稿交付物）

## 0. 已对齐的决策

| # | 决策点 | 结论 |
|---|---|---|
| 1 | 数据来源 | **新增只追加的业务事件表 `RentalEvent`**，在服务端已有接口中埋点；订单、锁档、AgentTrace 直接用 |
| 2 | 统计计算 | **全部实时查明细**（索引 + 缓存），不做汇总表；查询层留好接口，数据量上来后再换成汇总表 |
| 3 | 转化漏斗 | **只统计订单侧**：发起预约 → 商户确认 → 完成，同时统计拒绝、过期、取消的原因 |
| 4 | 第一期报表 | 预约转化、房源热度榜、带看与预约统计、短租入住率与估算收入、客户需求分布（暂不做顾问业绩、AI 效率） |
| 5 | AI 问数方案 | 长期是“语义层优先，覆盖不了再用受限 Text-to-SQL”；**第一期只做语义层**，回答不了的问题记录下来，二期按真实问题补 Text-to-SQL |
| 6 | 展示位置 | 商户工作台新增第 5 个 **「报表」Tab（仅 OWNER 可见）**，图表自己用 SVG 写；AI 问数是报表页顶部的提问框 |
| 7 | 套餐与额度 | 功能开关 `reports`（STANDARD、TEAM 开启）+ 额度 `aiAskDay`（TEAM 每天 50 次，可用 `planOverrides` 加赠）；套餐过期（LAPSED）后报表只读、AI 问数关闭 |
| 8 | 隐私与保留 | 事件只存 id、`actorKey`（登录/有会话取 `u:<userId>`，无会话取脱敏哈希，不落原始 IP）和枚举字段（不存手机号、对话原文）；同一主体 + 同一房源的曝光 30 分钟内只记一次；保留 13 个月，每天由 cron 分批清理 |
| 9 | 套餐命名与文档口径 | `TEAM` 统一为**「团队进阶版」**（「旗舰版」预留）；对外宣传中“获客漏斗”和“顾问业绩”标明为二期，一期聚焦**订单侧转化漏斗 + 5 张核心经营报表** |

---

## 1. 现有数据盘点

| 报表需要的数据 | 现有来源 | 缺口 → 处理方式 |
|---|---|---|
| 预约的发起、确认、完成、拒绝 | `PropertyOrder`（status / kind / intent / viewingMode / startAt / rejectReason）+ `PropertyOrderEvent`（状态流转时间） | ✅ 直接用，**上线当天就有历史数据**；⚠️ 备注更新（`cb67d68`）也会写 `fromStatus === toStatus` 的事件行，统计状态流转时必须过滤 `fromStatus IS DISTINCT FROM toStatus` |
| 短租入住 / 线下锁档 | `PropertyOrder(kind=STAY, checkIn/checkOut, estPriceCents)` + `RentalBlock` + `RentalUnit` | ✅ 直接用 |
| 房源曝光、详情、对比 | 只有 `AgentTrace.toolCalls`（只记了工具名/耗时/成败，没记 `propertyIds`）；`compare_properties(summarize: true)` 会绕过 `comparePropertiesTool`；`/api/rental/listings` 无会话校验 | ❌ → `RentalEvent`（同时覆盖工具层、`summarizeSelectedComparison` 与 `/listings`） |
| 视频播放 | `QuotaCounter` 里的月度流量桶和 2 小时去重键（会过期，没有房源维度） | ❌ → 在 `requestVideoPlay` 放行且 `dedup.count === 1`（未超额回退）时写 `RentalEvent`，由路由传入经枚举校验的 `surface` / `source` |
| 客户需求 | `Conversation.slots.preferences`（每次覆盖，只有最新一份） | ❌ → 在 `updateRentalState` 中写 `DEMAND_UPDATED` 事件 |
| AI 成本与调用记录 | `AgentTrace`（含 `providerId` / `costMicroCny`，内部按单模型重算，已支持 `qwen3.8-flash` 等版本计价） | ✅ AI 问数按同一 `requestId` 写 2 条明细（`report_ask_plan` / `report_ask_summary`） |
| 权限与越权审计 | `AuditLog` + `assertProviderAccess`（**已原生支持 `roles: ["OWNER"]`**，见 `staff/route.ts`） | ✅ 直接复用；新增 `report.view` / `report.ask` 审计动作 |
| AI 录房成本与速度（二期） | `RentalListingDraft`（`status` / `extractionMode` / `costMicroCny` / `extractMs`） | ✅ 现成数据源，一期不做 |
| 通知送达与任务队列 | `NotifyLog`、`Job` | 运维观测；二期“每周经营简报”复用通知通道 |

> [!NOTE]
> 行为类报表（热度、需求）**只能从埋点上线那天开始统计**，没法补以前的曝光数据。需求分布可以选做一个一次性脚本，用 `Conversation.slots` 的当前快照补一个初始值。

---

## 2. 总体架构

```mermaid
flowchart TB
  subgraph APP["app/ 路由层"]
    R1["GET /api/rental/reports/[report]"]
    R2["POST /api/rental/reports/ask"]
    TICK["/api/cron/tick（清理 13 个月前的事件）"]
  end
  subgraph SCENE["scenes/rental/analytics 场景层"]
    EV["events.ts 事件类型与埋点辅助"]
    RQ["reports/*.ts 5 张报表查询"]
    CAT["catalog.ts 指标与维度目录（语义层）"]
    ASK["ask.ts 规划 → 编译 → 执行 → 总结"]
    UI["ui/ReportsTab.tsx + charts/*"]
  end
  subgraph CORE["core/analytics 通用层"]
    W["recordEvent() 只追加写入、静默容错、去重"]
    QB["query-builder.ts 白名单 → 参数化 SQL"]
    RANGE["range.ts 上海时区日期区间与预设"]
    ENT["plan.ts reports 开关 / aiAskDay 额度"]
  end
  DB[("PostgreSQL<br/>RentalEvent / PropertyOrder / RentalBlock<br/>ReportAskLog / AgentTrace")]
  LLM["DashScope qwen-plus / qwen-turbo<br/>（mock 模式用规则解析）"]

  R1 --> RQ --> QB --> DB
  R2 --> ASK --> CAT
  ASK --> LLM
  ASK --> QB
  EV --> W --> DB
  TICK --> W
  RQ -.权限.-> ENT
  ASK -.额度.-> ENT
```

**分层约定**（沿用项目 ESLint 跨层隔离：`app/ → scenes/ → core/`）：
- `core/analytics/`：和具体场景无关，包括事件写入、日期区间、参数化 SQL 构建器、通用图表数据格式。
- `scenes/rental/analytics/`：租房场景的事件类型、报表统计口径、语义层目录、问数流程和 UI。

---

## 3. 数据模型（Prisma 迁移 `rental_analytics`）

```prisma
enum RentalEventType {
  PROPERTY_IMPRESSION   // 推荐结果 / 对比卡 / 房源库列表里出现了这套房
  PROPERTY_DETAIL       // 看了详情或打开了图文浏览
  PROPERTY_COMPARE      // 被放进对比
  VIDEO_PLAY            // 成功拿到播放签名（已有 2 小时去重）
  DEMAND_UPDATED        // 客户偏好有变化（来自 updateRentalState）
}

enum RentalEventSource {
  PRIVATE   // 私域链接（scopeKey = provider:<id>）
  CITY      // 同城聚合态
}

/// 只追加的业务事件表（报表与 AI 问数的行为数据来源；保留 13 个月）
model RentalEvent {
  id         String            @id @default(cuid())
  providerId String
  propertyId String?
  /// 事件主体键：有会话取 "u:<userId>"；无会话（如直开 /rental/listings）取脱敏哈希 "a:<hash>"，不落原始 IP
  actorKey   String
  type       RentalEventType
  source     RentalEventSource
  surface    String            // chat | listings | lightbox | merchant
  /// 只放有限的枚举/数值字段，例如 {"bedrooms":2,"budgetBucket":"40-60","elevator":true}
  meta       Json              @default("{}")
  /// 去重键：type:actorKey:propertyId:30 分钟时间桶；为空表示不去重
  dedupKey   String?           @unique
  createdAt  DateTime          @default(now()) @db.Timestamptz(3)

  @@index([providerId, type, createdAt])
  @@index([providerId, propertyId, createdAt])
  @@index([createdAt])
}

enum ReportAskStatus { OK UNSUPPORTED ERROR QUOTA_EXCEEDED }

/// AI 问数日志（统计口径追溯、二期 Text-to-SQL 需求池、成本对账）
model ReportAskLog {
  id           String          @id @default(cuid())
  providerId   String
  userId       String
  question     String          // 最多 200 字，入库前做敏感信息脱敏
  spec         Json?           // 校验通过的 QuerySpec
  status       ReportAskStatus
  reason       String?         // 回答不了的原因 / 错误摘要
  rowCount     Int             @default(0)
  costMicroCny Int             @default(0)
  totalMs      Int             @default(0)
  createdAt    DateTime        @default(now()) @db.Timestamptz(3)

  @@index([providerId, createdAt])
  @@index([status, createdAt])
}
```

**去重实现**：`dedupKey = PROPERTY_IMPRESSION:{actorKey}:{propertyId}:{floor(epoch/1800)}`，用 `createMany({ skipDuplicates: true })` 一次插入（底层是 `ON CONFLICT DO NOTHING`），**不需要额外查一次 QuotaCounter**。详情和对比事件也按 30 分钟去重；视频播放沿用已有的 2 小时去重（`vdedup:*`），不再设置 `dedupKey`。

---

## 4. 埋点设计（只在服务端埋，不信任前端上报）

| 事件 | 埋点位置 | 写入内容 |
|---|---|---|
| `PROPERTY_IMPRESSION` | `discoverProperties`、`compareProperties` 工具返回结果后；**`summarizeSelectedComparison`（`compare_properties` 带 `summarize: true` 会绕过工具层）**；房源库列表 API（`/api/rental/listings`） | 一次批量写入每套房的曝光，按 30 分钟去重；`/listings` 读可选 `getSessionUser()`，**绝不调用 `getOrCreateUser()`**，无会话时用脱敏 `actorKey` |
| `PROPERTY_DETAIL` | `getPropertyDetail` 工具；打开图文浏览的接口（补轻量的 `POST /api/rental/properties/[id]/view`，只接受在架房源，并按用户和 IP 限流） | `propertyId` |
| `PROPERTY_COMPARE` | `compareProperties` 工具 + **`summarizeSelectedComparison`**（`fallback.ts` 中带 `summarize: true` 的直连分支） | 每套参与对比的房源各写一条 |
| `VIDEO_PLAY` | `requestVideoPlay` 返回 `ok`、且是 2 小时内首次播放（`dedup.count === 1` 且未因配额超限回退） | `propertyId`，`meta.durationSec`；由路由传入经枚举校验的可选 `surface` / `source` 上下文 |
| `DEMAND_UPDATED` | `updateRentalState`，**只在偏好确实变化时**写入 | `meta` 记录分档后的预算、几居、电梯、海景、买/租意向 |

**写入原则**（和 `recordAgentTrace` 一样）：
- **静默容错**：埋点失败只打 `console.warn`，绝不影响对话和下单。
- **不阻塞响应**：`src/app/api/chat/route.ts` 已接入 Next.js 16 的 `after()`（经 `scheduleBackground` 传入 `handleChatTurn`）。在 `ToolRuntime` 或 `RentalCtx` 中补可选的 `scheduleBackground` 钩子，使工具与动作埋点也统一走 `after()`，同时保证单元测试可同步 await 或 stub。
- **归属规则**：`providerId` 一律取**房源所属商户**；`source` 根据会话的 `scopeKey` 判断是私域还是聚合态。
- **保留清理**：`cron/tick` 每天上海时间凌晨 3 点后执行一次（复用 `consumeQuota("analytics:purge:{yyyyMMdd}", 1, 25h)` 每日门闩，与 `plan-reminder.ts` / `video-reconcile.ts` 模式一致），每批删除 5,000 条 `createdAt < now() - 13 个月` 的记录。

---

## 5. 基础报表：统计口径与实现

所有报表的通用参数：`providerId`（必传，服务端会校验）、`range`（预设 `7d / 30d / 90d / this_month / last_month / custom`，最长 13 个月），日期一律按 `Asia/Shanghai` 时区切分。

| 报表 | 主要指标（口径） | 维度 / 展示方式 | 数据来源 |
|---|---|---|---|
| **① 预约转化** | 发起数 = 区间内创建的订单数；确认率 = 进入 CONFIRMED / CHECKED_IN / COMPLETED 的订单 ÷ 发起数；完成率 = COMPLETED（或 STAY 已入住）÷ 发起数；平均确认时长 = 第一次变成 CONFIRMED 的时间 − 创建时间（**必须过滤 `fromStatus IS DISTINCT FROM toStatus`**，避免备注更新事件污染）；拒绝、过期、取消原因 Top 5 | 按看房 / 短租、买 / 租分开看；漏斗图 + 原因排行 + 按周趋势 | `PropertyOrder` + `PropertyOrderEvent` |
| **② 房源热度榜** | 曝光、详情、对比、视频播放、预约数；**热度分** = 曝光×1 + 详情×3 + 对比×3 + 播放×5 + 预约×20（权重写成配置常量）；**冷门房源** = 在架满 7 天、近 14 天详情为 0、且曝光少于 5 | 排行表（可按任意一列排序）+ 冷门房源单独列出并给出建议（降价 / 补视频 / 下架） | `RentalEvent` + `PropertyOrder` |
| **③ 带看与预约统计** | 实地看房和视频带看的数量与占比；带看时段热力图（星期 × 小时，按 `startAt`）；按周趋势 | 环形图、热力格、折线图 | `PropertyOrder(kind=VIEWING)` |
| **④ 短租入住率与估算收入** | 入住率 = (有效订单间夜数 + 线下锁档间夜数) ÷ (在架套间数 × 区间天数)；估算收入 = Σ 有效订单的 `estPriceCents`，按落在区间内的间夜数折算 | 按房源 / 套间排行 + 按月趋势 | `PropertyOrder(kind=STAY)` + `RentalBlock` + `RentalUnit`（用 `generate_series` 和 `daterange` 计算重叠天数） |
| **⑤ 客户需求分布** | 每位客户在区间内**最新一次**需求（`DISTINCT ON (userId)`）的分布：预算档、几居、电梯、海景、买/租；**供需缺口** = 某档需求的客户数 ÷ 该档在架房源数 | 分布柱状图 + 「缺口 Top 3」提示 | `RentalEvent(DEMAND_UPDATED)` + `Property` |

**实现要点**：
- 每张报表对应一个纯查询函数 `scenes/rental/analytics/reports/<name>.ts`，用 `db.$queryRaw` 和 `Prisma.sql` 拼参数化 SQL，返回统一结构 `ReportResult { kpis[], series[], table{columns, rows}, insights[] }`。
- **查询保护**：查询在事务中执行，先 `SET LOCAL statement_timeout = '5s'`；单张报表最多返回 500 行。
- **缓存**：
  - 历史区间缓存 5 分钟，包含今天的区间缓存 60 秒；缓存键包含 `providerId + report + range`。
  - `next.config.ts` 已开启 `cacheComponents: true`；优先评估 Next.js 16 的 `"use cache"` + `cacheLife` + `cacheTag(provider)`（实现前查阅 `node_modules/next/dist/docs/app/getting-started/caching.md` 与 `next-request-in-use-cache.md`）。如果不适用，退回到进程内带 TTL 的 LRU 缓存。
- **以后换成汇总表**：报表 API 只依赖 `ReportResult` 结构。当 `RentalEvent` 超过约 500 万行，或报表 p95 超过 800ms 时，在查询函数内部换成按天汇总表，API 和前端不用改。

**API**：
- `GET /api/rental/reports/[report]?providerId=&range=&from=&to=`，其中 `report ∈ conversion | heat | viewings | occupancy | demand`
- 鉴权链：`getSessionUser` → `assertProviderAccess({ roles: ["OWNER"], action: "report.view", ... })`（现有函数已原生支持 `roles` 参数，见 `staff/route.ts`）→ `loadEntitlement` 检查 `reports` 开关 → 套餐 LAPSED 时返回只读，最多只能查到到期日之前的数据；越权或查看报表写 `AuditLog`。

---

## 6. AI 问数（第一期：语义层）

### 6.1 处理流程

```mermaid
sequenceDiagram
  participant U as 店长
  participant API as POST /reports/ask
  participant P as 规划（qwen-plus 工具调用 / mock 规则）
  participant C as 编译器（白名单 → SQL）
  participant DB as PostgreSQL
  participant N as 总结（qwen-turbo）
  U->>API: 「最近30天哪些两居被看得多但没人约？」
  API->>API: 鉴权 OWNER + 检查 reports 开关 + 扣 aiAskDay 额度 + 全局 AI 上限
  API->>P: 问题 + 指标目录摘要 + 今天日期
  P-->>API: QuerySpec 或 unsupported(原因)
  API->>API: zod 校验 QuerySpec（失败 → 当作 UNSUPPORTED）
  API->>C: QuerySpec + providerId（由服务端注入）
  C->>DB: 参数化 SQL（只读事务，5 秒超时，最多 50 行）
  DB-->>API: rows
  API->>N: 问题 + 统计口径说明 + rows（截断）
  N-->>API: 一句话结论（数字校验不通过 → 用模板生成）
  API-->>U: 结论 + 图表 + 明细表 + 推荐追问
  API->>DB: 写 ReportAskLog + AgentTrace（scopeKey = report:ask）
```

### 6.2 语义层目录（`catalog.ts`，**唯一的统计口径来源**，报表和问数共用）

```ts
type MetricDef = {
  id: "orders_created" | "orders_confirmed" | "confirm_rate" | "orders_completed" | "avg_confirm_hours"
    | "impressions" | "details" | "compares" | "video_plays" | "heat_score"
    | "stay_nights" | "occupancy_rate" | "est_revenue" | "demand_users";
  label: string;            // 中文名
  synonyms: string[];       // 同义词，如「约看」「预约量」，给 mock 解析器和提示词用
  source: "orders" | "events" | "stays" | "demand";
  allowedDimensions: DimensionId[];
  unit: "count" | "ratio" | "hours" | "yuan" | "nights";
  sql: (ctx: CompileCtx) => Prisma.Sql;   // 只在服务端拼装
};
// 维度：day | week | month | weekday | hour | district | community | property
//       | bedrooms | intent | kind | viewingMode | status | source | budgetBucket
```

### 6.3 QuerySpec（规划器的输出契约，zod v4 的 `z.toJSONSchema()` 直接生成工具参数）

```ts
const querySpec = z.object({
  metrics: z.array(MetricId).min(1).max(3),
  dimensions: z.array(DimensionId).max(2).default([]),
  filters: z.array(z.object({
    dimension: DimensionId,
    op: z.enum(["eq", "in", "gte", "lte"]),
    value: z.union([z.string(), z.number(), z.array(z.string()).max(20)]),
  })).max(5).default([]),
  timeRange: z.union([
    z.object({ preset: z.enum(["today", "7d", "30d", "90d", "this_month", "last_month", "this_year"]) }),
    z.object({ from: IsoDate, to: IsoDate }),             // 最长 13 个月
  ]),
  compare: z.enum(["none", "previous_period", "yoy"]).default("none"),
  sort: z.object({ metric: MetricId, dir: z.enum(["asc", "desc"]) }).optional(),
  limit: z.number().int().min(1).max(50).default(20),
  chart: z.enum(["kpi", "line", "bar", "table", "funnel"]),
});
```

**编译器的安全约束**（单元测试必须覆盖）：
1. **`providerId` 只能由服务端注入**，QuerySpec 里不存在这个字段，模型没法指定别的商户。
2. 指标和维度都来自枚举白名单，SQL 片段全部来自 `catalog.ts`；`value` 一律作为参数传入，**不会拼进 SQL 字符串**。
3. 每个指标都会检查维度组合是否合法（例如 `occupancy_rate` 不能按 `viewingMode` 拆分），不合法就返回 `UNSUPPORTED` 并说明原因。
4. 只读事务 + 5 秒超时 + 最多 50 行。

### 6.4 回答不了、降级与 mock 模式
- **回答不了的问题**：规划器返回 `unsupported`，或校验、编译失败 → 前端提示“这个问题暂时回答不了，可以试试：…”（从目录里挑 3 个相近的问法）→ 写入 `ReportAskLog(status=UNSUPPORTED)`，**作为二期 Text-to-SQL 的需求池**。这种情况**调用 `refundQuota` 退回预扣的问数次数**。
- **关闭深度思考**：规划（`main` / `qwen-plus`）和总结（`fast` / `qwen-turbo`）两次调用均必须显式传 `enable_thinking: false`（与 `runner.ts` 和 `compare-summary.ts` 保持一致），避免隐性推理 token 放大延迟和成本。
- **总结的防幻觉**：结论里出现的数字必须能在 rows 中找到（允许四舍五入），否则改用模板「{指标}最高的是{维度值}（{数值}）」。
- **mock 模式**（`LLM_MODE=mock` 或今天的 AI 用量已到上限）：按同义词和关键词规则解析出 QuerySpec（例如识别「上个月」「两居」「视频带看」），保证没有 API Key 时也能演示，测试结果也稳定。

### 6.5 额度与成本
- 在 `plan.ts` 的 `PLAN_LIMITS` 中新增 `aiAskDay`：BASIC 0 / STANDARD 0 / TEAM 50；新增 `PLAN_FEATURES.reports`：BASIC false / STANDARD true / TEAM true。同步在 `MerchantOverview` 与 `MerchantPlanStrip.tsx` 中补齐 `aiAskUsedToday / aiAskLimitDay` 展示（统一 `TEAM` 名称为「团队进阶版」）。
- 扣减用 `consumeQuota("ask:{yyyyMMdd}:{providerId}", aiAskDay)`，并计入 `AI_DAILY_GLOBAL_QUOTA`；若规划返回 `UNSUPPORTED` 或执行报错，使用 `refundQuota` 退回本次预扣次数。
- **双 `AgentTrace` 记账**：由于 `recordAgentTrace()` 内部按单个 `model` + `usage` 重算 `costMicroCny`，AI 问数按同一 `requestId` 写入 2 条明细（`scopeKey: "report:ask"`，`toolCalls` 分别标为 `report_ask_plan` 和 `report_ask_summary`）；`ReportAskLog.costMicroCny` 记录两次调用的合计成本，确保对账与现有按模型统计口径一致。
- 单次成本估算：规划约 1.5k tokens（qwen-plus）+ 总结约 0.8k tokens（qwen-turbo），**每次约 ¥0.005**；50 次/天封顶，每个商户每月不超过约 ¥8。

---

## 7. 前端（「报表」Tab）

- `MerchantPanel` 的 `MerchantTab` 新增 `"reports"`，只有 OWNER 能看到。没开通报表的套餐显示**锁定的预览图 + 升级引导**（附示例数据截图），用来促进升级。
- 布局（手机优先）：顶部 AI 问数输入框（TEAM 才有，另外三档显示升级提示）→ 日期区间选择 → 5 张报表卡片，每张可以展开、收起，按需懒加载。
- 自己写图表组件 `scenes/rental/ui/charts/`：`KpiRow`、`LineChart`、`BarList`（横向排行）、`Funnel`、`Heatmap`、`DataTable`。
  - 纯 SVG + Tailwind，不引入第三方库，打包体积目标 < 12KB（gzip）；
  - 每个组件都要有 `aria-label` 和数据表格作为辅助说明，并处理空数据状态（“数据积累中，埋点从 X 月 X 日开始统计”）。
- AI 问数的回答卡片：一句话结论 → 自动选择的图表（按 `spec.chart`）→ 可展开的明细表 → 3 个推荐追问（可直接点击）→ 「统计口径」折叠区（显示用了哪些指标、维度和时间范围，方便店长确认数据可信）。

---

## 8. 质量与测试

| 类型 | 内容 | 位置 |
|---|---|---|
| 单元测试 | 日期区间预设与时区边界；去重键时间桶；热度分；入住率重叠天数；需求分档 | `scripts/reports.test.ts`（新增 `test:reports`） |
| 数据库集成测试 | 构造订单、锁档和事件数据后，5 张报表的数值与人工计算一致；**跨商户隔离**（商户 A 查不到商户 B 的数据） | 同上 |
| 安全测试 | QuerySpec 中混入 `providerId` 或未知指标、非法维度组合、超长时间范围、注入式 `value` → 全部被拒绝或参数化处理 | `scripts/report-ask.test.ts` |
| 问数评测集 | 约 40 条真实店长问法（含 10 条应该回答不了的问题），检查 QuerySpec 准确率 ≥ 85%、对「回答不了」的判断准确率 ≥ 90% | `scripts/eval-ask.ts`（沿用 `eval-rental.ts` 的形式） |
| 性能 | 合成 100 万条事件 + 2 万条订单，每张报表 p95 < 800ms；用 `EXPLAIN ANALYZE` 确认走了索引 | 一次性压测脚本 |
| 回归 | `npm test`、`typecheck`、`lint` 全部通过 | CI |

---

## 9. 开发迭代计划（约 16–18 人日）

> 启动时机：等第一个 pilot 客户上线支持后再开始实际开发。

```mermaid
flowchart LR
  M0["M0 口径评审<br/>0.5d"] --> M1["M1 事件埋点<br/>2.5d"] --> M2["M2 报表后端<br/>3d"] --> M3["M3 报表前端<br/>3d"]
  M1 --> M4["M4 语义层与编译器<br/>3.5d"] --> M5["M5 AI 问数接入与 UI<br/>3d"]
  M3 --> M6["M6 压测验收上线<br/>2d"]
  M5 --> M6
```

| 里程碑 | 交付物 | 验收标准 |
|---|---|---|
| **M0 口径评审**（✅ 已产出文档） | [REPORTS_METRICS.md](file:///Users/stevenjiang2020/Projects/yintan-barber/docs/REPORTS_METRICS.md) 指标字典定稿版；统一 `TEAM` 为「团队进阶版」 | 你确认 5 张报表的公式、阈值和热度分权重 |
| **M1 事件埋点**（**尽早上线**，越早开始积累数据越好） | 迁移 `RentalEvent`（含 `actorKey`）、`ReportAskLog`；`core/analytics/recordEvent`；5 个埋点（含 `summarizeSelectedComparison` 与无会话 `/listings`）；cron 保留清理；`plan.ts` 新增 `reports` 和 `aiAskDay` | 本地对话、浏览、AI 对比、播放后能看到正确去重的事件；埋点故障不影响主流程（有测试） |
| **M2 报表后端** | 5 个查询函数（含 `fromStatus IS DISTINCT FROM toStatus` 过滤）+ `GET /api/rental/reports/[report]` + `roles: ["OWNER"]` 鉴权与缓存 + `AuditLog` | 集成测试数值正确，跨商户隔离和 `STAFF` 拦截测试通过 |
| **M3 报表前端** | 「报表」Tab（`tabMap` 新增 `reports`）+ 6 个 SVG 图表组件 + 锁定态升级引导 + `MerchantPlanStrip` 联动 | 微信 H5 真机首屏 < 1.5s；空数据、LAPSED、BASIC、STANDARD 状态展示正确 |
| **M4 语义层与编译器** | `catalog.ts`（与报表共用口径）、`querySpec`、编译器、mock 规则解析器 | 安全测试全部通过；mock 模式下评测集准确率 ≥ 70% |
| **M5 AI 问数接入与 UI** | 规划和总结的 LLM 接入（`enable_thinking: false`）、额度预扣与退回、双 `AgentTrace` 记账、日志、回答卡片、推荐追问 | 评测集达标；成本与 `AgentTrace` 一致；回答不了的问题能在 `ReportAskLog` 中查到 |
| **M6 验收上线** | 压测、更新 `ARCHITECTURE.md` 和销售文档中的“即将上线”标注、给种子商户开通 | p95 达标；`npm test`、`typecheck`、`lint` 全部通过 |

---

## 10. 二期需求池（这次不做）

1. **受限 Text-to-SQL**：根据 `ReportAskLog(UNSUPPORTED)` 中的真实问题再决定是否做。需要这些安全措施：单独的只读账号 `analytics_ro`、`analytics` schema 下的脱敏视图、按 `app.provider_id` 过滤的 RLS、SQL 语法树白名单、只读事务、3 秒超时、最多 500 行。
2. **按天汇总表**：达到性能阈值后，在查询函数内部替换。
3. **顾问业绩报表、AI 接待与录房效率报表**（第一期没选的两张）。
4. **每周经营简报**：每周一通过企微群机器人或服务号模板消息推送上周的关键数据和 3 条建议。
5. **导出 CSV**，以及**前端行为漏斗**（如果以后需要访客 → 咨询这一段）。
