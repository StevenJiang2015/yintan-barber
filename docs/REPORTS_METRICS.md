# 租房场景基础报表与 AI 问数：指标字典定稿（M0）

> 状态：**M0 定稿（待第一个 pilot 客户上线支持后启动 M1 开发）**
> 适用范围：`rental` 场景；门店标准版（`STANDARD` ¥1,999/年：基础报表）/ 团队进阶版（`TEAM` ¥3,999/年：基础报表 + AI 问数；「旗舰版」名称预留）
> 关联设计稿：[REPORTS_AI_ASK_DESIGN.md](file:///Users/stevenjiang2020/Projects/yintan-barber/docs/v0/REPORTS_AI_ASK_DESIGN.md)

---

## 1. 全局口径约定

| 规则项 | 定稿值 |
|---|---|
| **业务时区** | 固定 `Asia/Shanghai`（UTC+8，无夏令时），所有自然日、周（周一至周日）、自然月切分复用 `src/core/time.ts` |
| **日期区间预设** | `today`、`7d`（含今日近 7 天）、`30d`（含今日近 30 天）、`90d`、`this_month`、`last_month`、`this_year`、`custom`（最长 13 个月） |
| **租户隔离** | 所有查询与 SQL 编译**必须强制注入服务端校验后的 `providerId`**；`RentalEvent.providerId` 一律取**房源所属商户** |
| **访问权限** | 仅商户 `OWNER` 角色可见（复用 `assertProviderAccess({ roles: ["OWNER"] })`）；`BASIC` 返回锁定预览；`LAPSED` 只读且最大结束日期截断至 `planExpiresAt` |
| **事件保留期** | `RentalEvent` 保留 **13 个月**（确保支持去年同期 `yoy` 对比）；每日上海时间 03:00 后由 `/api/cron/tick` 分批删除（每批 5,000 条） |
| **主体标识与去重** | `RentalEvent.actorKey`：有会话取 `u:<userId>`；无会话（如直开 `/rental/listings`）取脱敏哈希 `a:<hash>`，**不落原始 IP、不调 `getOrCreateUser()`**。曝光/详情/对比按 `30 分钟`时间桶去重（`floor(epoch / 1800)`）；视频播放沿用 `vdedup:*` 的 `2 小时`去重 |
| **状态流水过滤** | 读取 `PropertyOrderEvent` 计算首次状态变更时间或流转次数时，**必须加 `fromStatus IS DISTINCT FROM toStatus`**（过滤 `cb67d68` 新增的用户改备注事件） |
| **除零与空值** | 分母为 `0` 时比率返回 `null`（前端展示 `—`，绝不返回 `NaN` / `Infinity`）；货币入库统一为分（`Int`），展示与 AI 问数输出统一为元（`¥`） |
| **查询安全上限** | 基础报表：单次 `statement_timeout = '5s'`、最多返回 `500` 行；AI 问数：只读事务、`statement_timeout = '5s'`、最多返回 `50` 行 |

---

## 2. 套餐开关与额度（`src/core/plan.ts`）

| 档位 | 对外名称 | 年费 | `PLAN_FEATURES.reports` | `PLAN_LIMITS.aiAskDay` | 说明 |
|---|---|---:|---|---:|---|
| `BASIC` | 个人 / 夫妻版 | ¥999 | `false` | `0` | 报表 Tab 展示锁定预览与升级引导 |
| `STANDARD` | 门店标准版 | ¥1,999 | `true` | `0` | 可查看全部 5 张基础报表；顶部 AI 问数框锁定并引导升级 |
| `TEAM` | 团队进阶版 | ¥3,999 | `true` | `50` | 全部基础报表 + AI 问数（每日 50 次，可用 `planOverrides` 加赠） |

- **退回规则**：AI 问数预扣 `ask:{yyyyMMdd}:{providerId}` 后，若规划器返回 `UNSUPPORTED` 或编译/执行报错，调用 `refundQuota` 退回次数。
- **套餐过期（`LAPSED`）**：基础报表降级为只读（仅可查 `<= planExpiresAt` 数据），AI 问数关闭。

---

## 3. 5 张基础报表指标字典

### 3.1 报表 ①：预约转化（`conversion`）

- **数据源**：`PropertyOrder` + `PropertyOrderEvent`（✅ **上线即有历史数据**）
- **筛选维度**：`kind`（`VIEWING` / `STAY`）、`intent`（`SALE` / `RENT`）

| 指标 | ID | 公式 / 口径 | 单位 |
|---|---|---|---|
| 发起单数 | `orders_created` | `COUNT(*)` where `createdAt ∈ range` | `count` |
| 已确认单数 | `orders_confirmed` | 区间内创建的订单中，`status ∈ {CONFIRMED, CHECKED_IN, COMPLETED}` 或在 `PropertyOrderEvent` 中存在 `toStatus = 'CONFIRMED' AND fromStatus IS DISTINCT FROM 'CONFIRMED'` 的订单数 | `count` |
| 确认率 | `confirm_rate` | `orders_confirmed / orders_created` | `ratio` |
| 完成单数 | `orders_completed` | 区间内创建的订单中，`status = 'COMPLETED'`（短租含 `CHECKED_IN`）的订单数 | `count` |
| 完成率 | `complete_rate` | `orders_completed / orders_created` | `ratio` |
| 平均确认时长 | `avg_confirm_hours` | `AVG(首次有效 CONFIRMED 事件时间 - order.createdAt)`，单位小时；仅统计有有效确认事件的订单 | `hours` |
| 流失原因 Top 5 | `loss_reasons` | `status ∈ {REJECTED, EXPIRED, CANCELLED}` 按 `(status, COALESCE(rejectReason, 默认文案))` 分组计数取前 5 | 排行表 |

### 3.2 报表 ②：房源热度榜（`heat`）

- **数据源**：`RentalEvent`（⚠️ 自 M1 埋点上线日起累计）+ `PropertyOrder` + `Property`
- **默认排序**：`heat_score DESC`（前端支持按任意列排序）

| 指标 | ID | 公式 / 口径 | 单位 |
|---|---|---|---|
| 曝光数 | `impressions` | `COUNT(*)` where `type = 'PROPERTY_IMPRESSION'` | `count` |
| 详情查看数 | `details` | `COUNT(*)` where `type = 'PROPERTY_DETAIL'` | `count` |
| 对比次数 | `compares` | `COUNT(*)` where `type = 'PROPERTY_COMPARE'` | `count` |
| 视频播放数 | `video_plays` | `COUNT(*)` where `type = 'VIDEO_PLAY'`（2 小时去重后的首次放行） | `count` |
| 预约/意向数 | `orders_created` | 关联该 `propertyId` 且在区间内创建的订单数 | `count` |
| **热度分** | `heat_score` | `impressions × 1 + details × 3 + compares × 3 + video_plays × 5 + orders_created × 20`（权重常量集中于 `HEAT_WEIGHTS`） | `score` |

- **冷门房源判定阈值（定稿）**：
  - 在架时长 `>= 7 天`（`active = true AND createdAt <= now() - interval '7 days'`）
  - 近 `14 天`内 `details = 0` 且 `impressions < 5`
  - **建议标签**（规则生成）：无实拍视频 → `建议补拍视频`；有视频但曝光 < 5 → `建议推广/置顶`；有曝光无详情 → `建议检查封面或价格`。

### 3.3 报表 ③：带看与预约统计（`viewings`）

- **数据源**：`PropertyOrder(kind = 'VIEWING')`（✅ **上线即有历史数据**）

| 指标 / 视图 | 口径 | 展示 |
|---|---|---|
| 带看总量 | `startAt ∈ range` 且 `status NOT IN ('REJECTED', 'EXPIRED')` 的看房单数 | KPI |
| 实地 vs 视频占比 | 按 `viewingMode`（`IN_PERSON` / `VIDEO`）分组计数与占比 | 环形图 |
| 带看时段热力图 | 按上海时区 `weekday (0-6) × hour (8-21)` 统计 `startAt` 分布 | 热力格 |
| 按周趋势 | 按自然周（周一为起点）分别统计实地与视频带看单量 | 双折线图 |

### 3.4 报表 ④：短租入住率与估算收入（`occupancy`）

- **数据源**：`PropertyOrder(kind = 'STAY')` + `RentalBlock` + `RentalUnit`（✅ **上线即有历史数据**）
- **有效订单状态**：`status ∈ {CONFIRMED, CHECKED_IN, COMPLETED}`（不含 `PENDING`、`REJECTED`、`EXPIRED`、`CANCELLED`）
- **重叠间夜计算**：区间为左闭右开 `[rangeStart, rangeEndExclusive)`，每笔订单/锁档重叠天数为 `GREATEST(0, LEAST(endDate, rangeEndExclusive) - GREATEST(startDate, rangeStart))`（PostgreSQL `daterange` 交集，退房日不占当日）。

| 指标 | ID | 公式 / 口径 | 单位 |
|---|---|---|---|
| 可售总间夜 | `available_nights` | 在架物理套间数（`RentalUnit.active = true AND Property.active = true AND rentEnabled = true`）× 区间天数 | `nights` |
| 订单间夜数 | `stay_nights` | 有效 `STAY` 订单与区间重叠的间夜之和 | `nights` |
| 锁档间夜数 | `blocked_nights` | `RentalBlock` 与区间重叠的间夜之和（排除已被同套间重叠订单覆盖的部分） | `nights` |
| **入住率** | `occupancy_rate` | `(stay_nights + blocked_nights) / available_nights`（封顶 `100%`） | `ratio` |
| **估算收入** | `est_revenue` | `Σ (estPriceCents × 区间重叠间夜 / 订单总间夜) / 100` | `yuan` |

### 3.5 报表 ⑤：客户需求分布（`demand`）

- **数据源**：`RentalEvent(type = 'DEMAND_UPDATED')`（⚠️ 自 M1 上线日起；可选脚本用 `Conversation.slots.preferences` 补初始快照）+ `Property(active = true)`
- **去重口径**：区间内每位客户取**最新一次**需求事件（`DISTINCT ON (actorKey) ORDER BY createdAt DESC`）。

**预算分档（买房 `SALE`，单位万元）**：`< 20` / `20-35` / `35-50` / `50-80` / `80+` / `未指定`
**预算分档（租房 `RENT`，单位元/晚）**：`< 100` / `100-200` / `200-350` / `350+` / `未指定`
**其他枚举维度**：`bedrooms`（`1` / `2` / `3` / `4+`）、`hasElevator`（`true` / `false`）、`seaView`（`true` / `false`）、`intent`（`SALE` / `RENT`）

| 指标 | ID | 公式 / 口径 | 单位 |
|---|---|---|---|
| 需求客户数 | `demand_users` | `COUNT(DISTINCT actorKey)`（区间内最新偏好命中该档位） | `count` |
| 对应在架房源数 | `supply_properties` | `Property` 中 `active = true` 且满足该档位条件的套数 | `count` |
| **供需缺口比** | `supply_gap_ratio` | `demand_users / GREATEST(supply_properties, 1)`（取 Top 3，在架为 0 且有需求时优先提示「缺货」） | `ratio` |

---

## 4. 语义层目录定稿（`scenes/rental/analytics/catalog.ts`）

> 基础报表与 AI 问数**共用本目录定义的指标与维度**；任何不在此表内的字段一律拒绝编译并记为 `ReportAskLog(status=UNSUPPORTED)`。

### 4.1 指标白名单

| MetricId | 中文名 | 常用同义词（给 mock 解析与 Prompt） | 数据域 `source` | 允许维度 | 单位 |
|---|---|---|---|---|---|
| `orders_created` | 发起单数 | 预约量、约看数、下单数、意向单数 | `orders` | `day`, `week`, `month`, `district`, `community`, `property`, `bedrooms`, `intent`, `kind`, `viewingMode`, `status`, `source` | `count` |
| `orders_confirmed` | 已确认单数 | 接单数、确认预约 | `orders` | 同上 | `count` |
| `confirm_rate` | 确认率 | 接单率、通过率 | `orders` | `day`, `week`, `month`, `intent`, `kind`, `viewingMode`, `district`, `property` | `ratio` |
| `orders_completed` | 完成单数 | 已完成、带看完成、已入住 | `orders` | 同 `orders_created` | `count` |
| `avg_confirm_hours` | 平均确认时长 | 响应时间、确认速度 | `orders` | `day`, `week`, `month`, `kind`, `intent`, `viewingMode` | `hours` |
| `impressions` | 曝光量 | 展示次数、推荐次数 | `events` | `day`, `week`, `month`, `district`, `community`, `property`, `bedrooms`, `source` | `count` |
| `details` | 详情查看数 | 点击数、浏览量、看得多 | `events` | 同 `impressions` | `count` |
| `compares` | 对比次数 | 加入对比、PK次数 | `events` | 同 `impressions` | `count` |
| `video_plays` | 视频播放数 | 播视频、实拍播放 | `events` | 同 `impressions` | `count` |
| `heat_score` | 热度分 | 热门度、综合热度、最火 | `events` | `district`, `community`, `property`, `bedrooms` | `score` |
| `stay_nights` | 入住间夜 | 短租晚数、已订天数 | `stays` | `day`, `week`, `month`, `district`, `community`, `property` | `nights` |
| `occupancy_rate` | 入住率 | 出租率、满房率 | `stays` | `week`, `month`, `district`, `community`, `property` | `ratio` |
| `est_revenue` | 估算收入 | 预计租金、短租营收 | `stays` | `week`, `month`, `district`, `community`, `property` | `yuan` |
| `demand_users` | 需求客户数 | 想要人数、客群需求、问的人 | `demand` | `intent`, `bedrooms`, `budgetBucket`, `district` | `count` |

### 4.2 维度白名单

`day`、`week`、`month`、`weekday`、`hour`、`district`、`community`、`property`、`bedrooms`、`intent`、`kind`、`viewingMode`、`status`、`source`、`budgetBucket`

- **跨数据域限制（一期）**：单次 `QuerySpec` 最多选 `3` 个指标，但必须来自**同一兼容域**（例外：`heat_score` 可同时关联 `events` 与 `orders` 按 `propertyId` 左连接）。不兼容组合直接返回 `UNSUPPORTED` 并推荐相近问法。

### 4.3 AI 问数双模型与防幻觉约束

| 环节 | 模型档位 | 参数要求 | 记账 |
|---|---|---|---|
| 规划（NL → `QuerySpec`） | `main`（`qwen-plus`） | 显式传 `enable_thinking: false`，zod v4 `z.toJSONSchema()` 输出工具参数 | `AgentTrace`（`scopeKey="report:ask"`, `toolCalls=[{ name: "report_ask_plan", ... }]`） |
| 总结（rows → 一句话结论） | `fast`（`qwen-turbo`） | 显式传 `enable_thinking: false`；**数字核验**：结论中的每个数字必须匹配 `rows`（允许四舍五入），否则回退模板 | `AgentTrace`（同一 `requestId`, `toolCalls=[{ name: "report_ask_summary", ... }]`） |
| 汇总账本 | — | — | `ReportAskLog.costMicroCny` = 两次调用成本之和 |

---

## 5. 二期预留项（本期明确不做）

1. 受限 Text-to-SQL（基于 `ReportAskLog(status=UNSUPPORTED)` 真实问题池评估）
2. 按天汇总表（触发阈值：`RentalEvent > 500 万行` 或报表 p95 `> 800ms`）
3. 顾问业绩报表、AI 接待与录房效率报表（复用 `RentalListingDraft` 与 `AgentTrace`）
4. 访客 → 咨询 → 留资全链路获客漏斗
5. 每周经营简报推送（企微/模板消息）与 CSV 导出
