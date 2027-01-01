# P0-1 ～ P0-5 极简设计与实现方案

> 基于 `/grill-me` 与 UAT 闭环对齐结论编写。目标：**简单有效、零过度设计、可维护、直接放大 24h AI 数字前台价值**。
> 关联文档：[UAT_READINESS_AND_VALUE_AMPLIFICATION.md](./UAT_READINESS_AND_VALUE_AMPLIFICATION.md) · [REPORTS_METRICS.md](../REPORTS_METRICS.md)

---

## 一、五项核心决策总览

| 项 | 决策方案 | 改表？ |
|---|---|---|
| **P0-1 客户 AI 跟进简报** | 下单后在异步 `notify` 任务内，结合 `slots.preferences` + 对比房源 + 最近 ≤10 条客户原话，调用快模型（`qwen-turbo`、`enable_thinking: false`）生成 3 行简报并缓存至 `PropertyOrder.aiBriefing`；LLM 关闭/异常或零对话时自动回退纯规则拼接 | 仅加 1 个可空列 `PropertyOrder.aiBriefing Json?` |
| **P0-2 `STAY` 通知 + B 端个人微信** | 放开 `notify.ts` 中对 `STAY` 租房单的拦截，与 `VIEWING` 对称通知；B 端遵循 **「企微优先、无企微走个人微信」**（无重复打扰；待确认推本店已绑微信的活跃 `OWNER`/`STAFF`，接单后推跟进人或 `OWNER`） | 零改表 |
| **P0-3 完单话术纠偏 + 去海景硬编码** | 新增零改表纯函数模块 `city-profile.ts`（内置 `yintan` 专属文案 + 通用中性兜底）；修复 `workflow.ts` 看房完单/婉拒/超时话术按 `SALE / RENT` 区分，并清除 `client.tsx`、`prompt.ts`、`fallback.ts` 的银滩硬编码 | 零改表 |
| **P0-4 单套房直达深链 + 一键朋友圈文案** | `sharePath` 改为 `/rental?p=<providerId>&prop=<propertyId>`；进入后自动打开该套房详情/视频（`useRef` 防重触发 + `replaceState` 清掉 `prop` 保留 `p/src`）；「我的房源」新增纯函数生成的朋友圈文案（链接自动附 `&src=pyq` 归因） | 零改表 |
| **P0-5 最小埋点 `RentalEvent`（M1）+ `?src=` 归因 + 周战报** | 对齐 [REPORTS_METRICS.md](../REPORTS_METRICS.md) M0 口径落地 `RentalEvent` 表（无外键防删房连坐、`bucketKey @unique` 幂等去重、不落原始 IP、13 个月保留由 cron 清理），支持 `dy/xhs/sph/pyq/wx/other` 归因与 `scripts/rental-weekly-report.ts` 只读周战报脚本 | 新增 1 张轻量事件表 `RentalEvent` |

---

## 二、P0-1：客户 AI 跟进简报结构

```ts
export type OrderAiBriefing = {
  tags: string[];           // 如 ["买房", "预算≤30万", "2居", "电梯", "集中供暖"]
  summary: string;          // 2–3 句诉求浓缩（含对比过的房源与顾虑点）
  opener: string;           // 1 句首电推荐开场白
  comparedTitles?: string[];
  source: "llm" | "rule";
  generatedAt: string;
};
```

- **隐私与隔离**：`aiBriefing` 仅在 `toRentalOrderView(order, { forMerchant: true })` 下发到 B 端工作台，绝不返回给 C 端；暂不展示整段原始聊天记录。
- **零幻觉兜底**：价格/面积/房源名仅引用 `slots` 与数据库真实标题；LLM 只负责浓缩“诉求 + 顾虑 + 开场白”，超时或 mock 模式无感回退 `rule`。
- **展示位置**：
  - B 端工作台订单详情卡内展示 **「AI 跟进简报」**（标签 + 摘要 + 推荐开场白 + 一键复制按钮）；
  - 外部通知 `order_submitted` 自动附带 1 行浓缩摘要（`｜简报：...`）。

---

## 三、P0-2：通知通道矩阵（严格单通道、零误发短信）

| 事件 | C 端 | B 端（有 `wecomWebhook`） | B 端（无 `wecomWebhook`） |
|---|---|---|---|
| `order_submitted`（`VIEWING` / `STAY`） | — | 企微群 | 已绑 `openid` 的活跃 `OWNER` + `STAFF`（去重，上限 10 人） |
| `order_remark_updated` | — | 企微群 | 跟进人（`handledByMemberId`）或活跃 `OWNER` |
| `order_confirm` / `order_reject` | 客户 `openid` | — | — |
| `order_cancel`（客户取消） | — | 企微群 | 跟进人或活跃 `OWNER` |
| `order_cancel`（商户取消） | 客户 `openid` | — | — |
| `order_expire` | 客户 `openid` | 企微群 | 跟进人或活跃 `OWNER` |

---

## 四、P0-3：城市画像与完单话术规则

- **`city-profile.ts`**：按 `cityId` 返回 `tagline`、`welcomeSale`、`welcomeRent`、`defaultSuggestions`、`quickLabels`、`showBeachDistance`、`showCentralHeating`；`yintan` 保留现有银滩特色，未知新城市自动回退中性专业文案（如 `对比热销好房`、`对比高性价比两居`）。
- **`workflow.ts`**：
  - `VIEWING + SALE` 完单：`["我想约二看或聊细节", "对比其他好房"]`
  - `VIEWING + RENT` 完单：`["这套我想按天租", "对比其他好房"]`
  - `reject / expire`：`["对比热销好房", "按天/月租房推荐"]`

---

## 五、P0-4：单套房直达深链 + 一键朋友圈文案（零改表）

### 5.1 实现要点与防踩坑设计
- **深链格式**：`sharePath = /rental?p=<providerId>&prop=<propertyId>`（城市由服务端依据 `Provider.cityId` 权威推导，不冗余拼 `&city=`）。
- **前端防重与隔离**：
  - `client.tsx` 的 `useSceneEffects` 读取 URL 中的 `prop` 参数，用 `useRef` 保证每个 `prop` 只自动触发 1 次 `view_property`（避免 StrictMode / 重渲染重复发消息）；
  - 触发后立刻用 `window.history.replaceState` 仅移除 `prop`，保留 `p` / `city` / `mode` / `src`（刷新不重复刷消息，渠道归因不丢）；
  - 服务端 `getPropertyDetailById` 强制校验 `scopeProviderId`，伪造他店 `prop` 一律返回未找到（零越权泄露）。
- **朋友圈文案生成（纯函数 `src/scenes/rental/domain/share.ts`）**：
  - 仅拼接库内真实字段（标题、小区、户型、面积、是否含实拍视频、真实售价/日租起价），**零大模型幻觉、零 Token**；
  - 分享链接自动追加 `&src=pyq`，让朋友圈带来的访问直接进入 P0-5 渠道归因统计；
  - 工作台「我的房源」每套卡片提供紧凑的 `直达链接` 与 `朋友圈文案` 两个一键复制按钮（适配 375px 手机宽度）。

---

## 六、P0-5：最小行为埋点 `RentalEvent`（M1）+ `?src=` 归因 + 周战报

### 6.1 表结构（对齐 [REPORTS_METRICS.md](../REPORTS_METRICS.md) M0）
```prisma
enum RentalEventType {
  PROPERTY_IMPRESSION
  PROPERTY_DETAIL
  PROPERTY_COMPARE
  VIDEO_PLAY
  DEMAND_UPDATED
}

model RentalEvent {
  id         String          @id @default(cuid())
  providerId String
  propertyId String?
  actorKey   String          // u:<userId> 或加盐哈希 a:<hash16>（绝不存原始 IP）
  type       RentalEventType
  source     String?         // 白名单：dy | xhs | sph | pyq | wx | other
  bucketKey  String?         @unique // 幂等去重键（30 分钟桶 / 视频 2 小时桶）
  payload    Json?
  createdAt  DateTime        @default(now()) @db.Timestamptz(3)

  @@index([providerId, type, createdAt])
  @@index([propertyId, type, createdAt])
  @@index([providerId, source, createdAt])
  @@index([createdAt])
}
```
- **不建外键**：删除草稿/测试房源绝不报错或抹除历史经营统计。
- **故障隔离**：全部埋点写入在 `events.ts` 内 `try/catch` 降级日志 + `void ...catch(() => {})` 调用，**埋点异常永不阻断对话、视频播放与房源库主链路**。
- **隐私合规**：无会话访问（如直开 `/rental/listings`）只用 `TOKEN_SECRET` 加盐 SHA-256 截断生成 `a:<hash16>`，不存原始 IP，不调用 `getOrCreateUser()`（防误触 `20/IP/小时` 匿名建号限流）。

### 6.2 采集点与去重窗口
| 事件 | 触发位置 | 去重窗口 | `providerId` 口径 |
|---|---|---|---|
| `PROPERTY_IMPRESSION` | `discoverPropertiesTool`、`/api/rental/listings`（最多取前 20 条） | 30 分钟桶 | **取房源所属商户** |
| `PROPERTY_DETAIL` | `getPropertyDetailTool` | 30 分钟桶 | **取房源所属商户** |
| `PROPERTY_COMPARE` | `comparePropertiesTool` | 30 分钟桶 | **取各房源所属商户** |
| `VIDEO_PLAY` | `requestVideoPlay`（仅 `dedup.count === 1` 首次放行） | 2 小时桶 | **取视频所属商户** |
| `DEMAND_UPDATED` | `updateRentalStateTool`（仅私域态且偏好字段非空） | 30 分钟桶（按偏好摘要） | `ctx.scope.providerId` |

### 6.3 保留期与自动清理
- 保留 **13 个月（396 天）**，满足后续 `yoy` 同比。
- 在 `/api/cron/tick` 中调用 `purgeExpiredRentalEvents()`：仅在上海时间 **03:00–03:59**（或每次低成本 LIMIT 5000 批量删，无过期数据直接 0 行退出）分批删除。

### 6.4 渠道归因 `?src=` 与只读「本周 AI 值班战报」
- **白名单归一化（`normalizeTrafficSource`）**：`dy`（抖音）、`xhs`（小红书）、`sph`（视频号）、`pyq`（朋友圈）、`wx`（微信私聊）、`other`。
- `SceneScope` 新增可选 `source?: string`，由 `resolveRentalScope` 与 `client.tsx` `parseScope` 透传（并保留在 `listingsHref` 中）。
- **只读战报脚本**：`scripts/rental-weekly-report.ts`（`npm run rental:report:weekly -- --provider <id> [--days 7]`），汇总活跃访客数、**夜间/非工作时段（20:00–08:00 CST）占比**、渠道分布、热度 Top 3、本周意向单（看房/短租、确认/完成）与高频偏好 Top 3，直接输出可粘贴发给老板的微信文本。

---

## 七、改动清单与验收项

- **数据库**：
  - `prisma/schema.prisma` + `prisma/migrations/20270101160000_order_ai_briefing/migration.sql`（P0-1）
  - `prisma/migrations/20270101211000_rental_event/migration.sql`（P0-5）
- **新增模块**：
  - `src/scenes/rental/domain/briefing.ts`（P0-1）
  - `src/scenes/rental/domain/city-profile.ts`（P0-3）
  - `src/scenes/rental/domain/share.ts`（P0-4）
  - `src/scenes/rental/domain/events.ts`（P0-5）
  - `scripts/rental-weekly-report.ts`（P0-5）
- **核心改动**：`src/core/scene.ts`、`cards.ts`、`domain/order.ts`、`domain/notify.ts`、`domain/merchant-properties.ts`、`domain/media-play.ts`、`workflow.ts`、`prompt.ts`、`fallback.ts`、`tools.ts`、`index.ts`、`ui/client.tsx`、`ui/MerchantPanel.tsx`、`ui/MerchantPropertiesTab.tsx`、`app/api/rental/listings/route.ts`、`app/api/rental/media/[id]/play/route.ts`、`app/api/cron/tick/route.ts`、`package.json`
- **验证**：`scripts/rental.test.ts` 新增 P0-1 ～ P0-5 单测，通过 `prisma generate`、`typecheck`、`lint` 与自动化测试。
