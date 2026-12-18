# Phase 0 详细分析与修改设计方案（平台底座最小解耦 + 单体 Agent v2 内核）

> **设计目标**：围绕 [RENTAL_VIEWING_DESIGN.md](file:///home/antigravity/StevenJiang2015/yintan-barber/docs/RENTAL_VIEWING_DESIGN.md)（第七、八节）与 [RENTAL_SINGLE_AGENT_V2.md](file:///home/antigravity/StevenJiang2015/yintan-barber/docs/RENTAL_SINGLE_AGENT_V2.md)，完成多场景、多商户与 RAG 底座的**最小结构性解耦**。
> **工程准则**：**高质量、简单、可靠、易修改维护**——不引入重型框架，不破坏理发场景现有功能与测试，核心层新增代码控制在清晰、单职责的小文件内。

---

## 一、已对齐的 5 项核心决策

| # | 决策分支 | 已确认结论 |
|---|---|---|
| 1 | **数据模型与迁移边界** | 一次迁移建齐 7 张核心表（`Provider` / `ProviderMember`、`KnowledgeDoc` / `KnowledgeChunk`、`QuotaCounter`、`AgentTrace`、`AuditLog`）并扩展 `Conversation.scopeKey`；理发 `Shop` 零侵入不动 |
| 2 | **前端壳层与 `CardHandlers` 解耦** | 彻底通用化 `CardHandlers`（去除 `onPick/onPickSlot/openGallery/onBooked`），微调理发 3 个卡片组件（约 15 行）；新增 `GET /api/scenes/[scene]/bootstrap`，保留 `/api/session` 做理发兼容转发 |
| 3 | **V5a 输出事实核验策略** | 保持流式不闪退：检测到文本价格/折扣与工具 `facts` 账本矛盾时，记录 `AgentTrace.factCheckMismatch = true`，并在本轮末尾确定性追加轻量校对提示 |
| 4 | **`core/llm` 与 `core/rag` 选型** | 新增 `LLM_FAST_MODEL`（默认 `qwen-turbo`）与 `LLM_EMBED_MODEL`（默认 `text-embedding-v3`，512 维）；`core/rag` 采用 PG `Float[]` 余弦(0.65) + 中文 Bigram(0.35) RRF，`mock`/无 Key 降级纯 Bigram，经单函数接口预留 Phase 3 `pgvector` 切换 |
| 5 | **`QuotaCounter` 限流与日配额** | 新增 `core/quota.ts`，PG 原子 SQL 统一承载跨实例限流（短信/预约/对话 3 处全切换，超限 429）与单用户日 AI 配额（默认 30 次/日，超限静默切 `runFallback` 不丢成交），`/api/cron/tick` 顺手清理过期桶 |

---

## 二、目录演进与文件变更清单

对照目录演进预览，Phase 0 涉及的全部新增（`+`）与修改（`~`）文件如下：

```text
prisma/
├── schema.prisma                            (~) 扩展 Conversation.scopeKey + 新增 7 张核心表
└── migrations/<ts>_phase0_core_platform/    (+) 单次核心底座迁移 SQL
src/
├── core/
│   ├── env.ts                               (~) 新增 LLM_FAST_MODEL / LLM_EMBED_MODEL / AI_DAILY_QUOTA 等可选环境变量
│   ├── media.ts                             (+) 统一图文分级缩放 + 视频/封面 CDN URL 封装
│   ├── images.ts                            (~) 改为薄兼容层 re-export core/media.ts（现有引用零改动）
│   ├── provider.ts                          (+) Provider / ProviderMember 权限校验与 AuditLog 写入
│   ├── quota.ts                             (+) PG QuotaCounter 原子限流、日 AI 配额判断与过期清理
│   ├── http.ts                              (~) 保留工具函数，标记进程内 rateLimit 已被 core/quota.ts 替代
│   ├── cards.ts                             (~) StreamEvent 新增 status / reset；CommonCard 新增 knowledge_sources
│   ├── conversation.ts                      (~) 支持 scopeKey（默认 "default"）与异步更新 summary、meta.toolTrace
│   ├── scene.ts                             (~) 增量扩展 SceneScope / ScenePromptParts / bootstrap / tryFastPath / selectModelTier
│   ├── llm/
│   │   ├── client.ts                        (+) OpenAI 单例工厂、双档模型路由、embed()、价格估算表
│   │   ├── trace.ts                         (+) AgentTrace 异步安全落库封装（写失败绝不阻断主流程）
│   │   └── index.ts                         (+) 统一导出
│   ├── rag/
│   │   ├── chunk.ts                         (+) Markdown 按标题/段落切分（<= 300 字）+ sha256 内容哈希
│   │   ├── ingest.ts                        (+) 幂等增量入库 KnowledgeDoc + KnowledgeChunk
│   │   ├── search.ts                        (+) Metadata 强过滤 + 余弦(0.65) + 中文 Bigram(0.35) RRF + ChunkRetriever 抽象
│   │   └── index.ts                         (+) 统一导出
│   └── agent/
│       ├── tool.ts                          (~) ToolKind 扩展为 read | draft | propose；ToolOutput 新增 facts
│       ├── context.ts                       (+) 上下文 Token 预算裁剪（历史 8 条 + summary）与异步滚动摘要触发器
│       ├── verify.ts                        (+) V5a 确定性事实账本核验（<1ms、0 Token）
│       ├── runner.ts                        (~) 单体 Agent v2（静态前缀+动态尾、read 并发、终轮 tool_choice=none、status/reset、失败升档）
│       └── chat.ts                          (~) 接入 scope 解析、QuotaCounter 限流与日配额静默降级、AgentTrace 记账与 after() 钩子
├── scenes/
│   ├── index.ts                             (~) 支持透传 SceneScope 与 scene.bootstrap
│   ├── cards.ts                             (~) 导出通用 BootstrapEnvelope 等基础类型，减少业务字段散落
│   ├── ui.ts                                (~) 同时导出 sceneCardRenderers 与 sceneClients（SceneClientConfig 注册表）
│   └── haircut/
│       ├── index.ts                         (~) 接入 bootstrap() 与 buildPromptParts()（复用原逻辑）
│       ├── tools.ts                         (~) updateBookingDraft.kind 改为 "draft"
│       └── ui/
│           ├── client.tsx                   (+) 理发场景客户端配置（顶栏、欢迎语、状态条、商家入口、图库事件监听）
│           ├── StyleCards.tsx               (~) h.onPick/openGallery → h.sendAction/navigate（~6 行）
│           ├── SlotPickerCard.tsx           (~) h.onPickSlot → h.sendAction（~5 行）
│           └── BookingCards.tsx             (~) h.session/onBooked → h.bootstrap/onCommitted（~6 行）
├── components/
│   ├── api.ts                               (~) 通用 BootstrapEnvelope、streamChat 支持 scene/scope 与 status/reset 事件
│   ├── cards/
│   │   ├── types.ts                         (~) 彻底通用化 CardHandlers（零理发类型残留）
│   │   ├── CardView.tsx                     (~) 补齐 knowledge_sources 通用引用卡渲染
│   │   └── KnowledgeSourcesCard.tsx         (+) 通用 RAG 引用出处折叠卡片
│   └── chat/
│       ├── ChatApp.tsx                      (~) 瘦身为纯场景无关对话壳层，接收 sceneId 从 sceneClients 驱动 UI
│       ├── MessageList.tsx                  (~) 去除 picked_style 硬编码判断，新增 status 进度条展示
│       └── Splash.tsx                       (~) 图标/配色改为通用或由配置注入
└── app/
    ├── page.tsx                             (~) 显式传 <ChatApp sceneId="haircut" />
    └── api/
        ├── scenes/[scene]/bootstrap/route.ts (+) 统一场景启动数据接口
        ├── session/route.ts                  (~) 薄兼容转发到 haircut bootstrap（保障 smoke.mjs / MerchantPanel）
        ├── chat/route.ts                     (~) 传入 Next.js after() 作为后台任务调度器
        ├── chat/history/route.ts             (~) 支持可选 scope 参数解析 scopeKey
        ├── bookings/route.ts                 (~) rateLimit → await checkRateLimit
        ├── sms/send/route.ts                 (~) rateLimit → await checkRateLimit
        └── cron/tick/route.ts                (~) 定时清理过期 QuotaCounter 记录
eslint.config.mjs                            (~) 新增 components/** 禁止引用 scenes/<name>/** 内部实现规则
scripts/
├── scene.test.ts                            (~) 适配 ToolKind("draft")，新增 Phase 0 核心模块单测
└── phase0.test.ts                           (+) 专项单测：RAG 混合检索/mock 降级、V5a 核验、runner v2 并发与终轮、context 预算、QuotaCounter/Provider
```

---

## 三、分模块详细设计

### 模块 1：Prisma 数据模型与迁移（`prisma/schema.prisma`）

保持理发业务表（`Shop` / `Stylist` / `Service` / `Style` / `Booking` / `BookingEvent` / `Review`）**零改动**。仅在核心段做如下增量：

1. **`Conversation` 扩展 `scopeKey`**
   - 新增字段 `scopeKey String @default("default")`；
   - 唯一索引由 `@@unique([userId, sceneId])` 迁移为 `@@unique([userId, sceneId, scopeKey])`；
   - 现有数据迁移自动填充 `"default"`，理发场景零影响。

2. **7 张新增核心表设计要点**

```prisma
enum ProviderMemberRole {
  OWNER
  STAFF
}

model Provider {
  id           String           @id @default(cuid())
  sceneId      String
  cityId       String?
  name         String
  phone        String?
  wechatId     String?
  wecomWebhook String?
  status       String           @default("ACTIVE") // ACTIVE | SUSPENDED
  config       Json             @default("{}")
  createdAt    DateTime         @default(now()) @db.Timestamptz(3)
  updatedAt    DateTime         @updatedAt @db.Timestamptz(3)
  members      ProviderMember[]

  @@index([sceneId, cityId, status])
}

model ProviderMember {
  id         String             @id @default(cuid())
  providerId String
  provider   Provider           @relation(fields: [providerId], references: [id], onDelete: Cascade)
  userId     String
  user       User               @relation(fields: [userId], references: [id], onDelete: Cascade)
  openid     String?
  role       ProviderMemberRole @default(STAFF)
  active     Boolean            @default(true)
  createdAt  DateTime           @default(now()) @db.Timestamptz(3)

  @@unique([providerId, userId])
  @@index([userId, active])
}

model KnowledgeDoc {
  id          String           @id @default(cuid())
  sceneId     String
  cityId      String?
  districtId  String?
  communityId String?
  slug        String
  title       String
  category    String           @default("guide")
  tags        String[]         @default([])
  contentHash String
  createdAt   DateTime         @default(now()) @db.Timestamptz(3)
  updatedAt   DateTime         @updatedAt @db.Timestamptz(3)
  chunks      KnowledgeChunk[]

  @@unique([sceneId, slug])
  @@index([sceneId, cityId, districtId, communityId])
}

model KnowledgeChunk {
  id          String       @id @default(cuid())
  docId       String
  doc         KnowledgeDoc @relation(fields: [docId], references: [id], onDelete: Cascade)
  sceneId     String
  cityId      String?
  districtId  String?
  communityId String?
  heading     String       @default("")
  content     String
  tags        String[]     @default([])
  embedding   Float[]      @default([])
  chunkIndex  Int          @default(0)
  createdAt   DateTime     @default(now()) @db.Timestamptz(3)

  @@index([sceneId, cityId])
  @@index([communityId])
}

model QuotaCounter {
  key       String   @id
  count     Int      @default(0)
  expiresAt DateTime @db.Timestamptz(3)

  @@index([expiresAt])
}

model AgentTrace {
  id                String   @id @default(cuid())
  requestId         String
  conversationId    String
  sceneId           String
  scopeKey          String   @default("default")
  providerId        String?
  channel           String   // action | fast_path | llm | fallback
  model             String?
  toolRounds        Int      @default(0)
  toolCalls         Json     @default("[]")
  promptTokens      Int      @default(0)
  cachedTokens      Int      @default(0)
  completionTokens  Int      @default(0)
  costMicroCny      Int      @default(0)
  ragTopScore       Float?
  factCheckMismatch Boolean  @default(false)
  ttftMs            Int?
  totalMs           Int      @default(0)
  ok                Boolean  @default(true)
  fallbackReason    String?
  createdAt         DateTime @default(now()) @db.Timestamptz(3)

  @@index([sceneId, createdAt])
  @@index([conversationId, createdAt])
  @@index([providerId, createdAt])
}

model AuditLog {
  id         String   @id @default(cuid())
  providerId String?
  actorId    String?
  actorRole  String   // user | merchant | admin | system
  action     String
  targetType String
  targetId   String
  result     String   // allow | deny
  diff       Json?
  ip         String?
  createdAt  DateTime @default(now()) @db.Timestamptz(3)

  @@index([providerId, createdAt])
  @@index([action, createdAt])
}
```

> **设计亮点**：`KnowledgeDoc/KnowledgeChunk` 在 Phase 0 不对尚不存在的 `City/Community` 建外键，只存逻辑 `cityId / districtId / communityId` 字符串与索引，这样 Phase 0 独立可跑、可测，Phase 1 加地理主表时无需回改核心表！

---

### 模块 2：`core/provider.ts`、`core/quota.ts` 与 `core/media.ts`

#### 2.1 `src/core/provider.ts`（统一多商户鉴权 + 审计）
- **`getProviderMembership(providerId, userId)`**：查询 `ProviderMember`（`active: true`）且关联 `Provider.status === "ACTIVE"`。
- **`assertProviderAccess(opts: { providerId, userId, roles?, targetType, targetId, action, ip? })`**：
  - 校验失败时**先写 `AuditLog(result: "deny", action: "auth.cross_provider_denied")` 再抛出 `fail(403, "forbidden", "无权操作该商户资源")`**。
  - 纯函数 `evaluateProviderAccess(...)` 拆出，便于零数据库单测。
- **`writeAuditLog(entry)`**：统一写入 `AuditLog`，内部 `try/catch` 保证审计写入异常不阻断读路径（敏感越权拒绝路径依然 `await` 落库）。

#### 2.2 `src/core/quota.ts`（PG 跨实例原子计数）
单条原子 PostgreSQL `UPSERT` 完成「过期重置 + 计数自增」，无需分布式锁或 Redis：

```sql
INSERT INTO "QuotaCounter" ("key", "count", "expiresAt")
VALUES ($1, 1, $2)
ON CONFLICT ("key") DO UPDATE SET
  "count" = CASE WHEN "QuotaCounter"."expiresAt" <= NOW() THEN 1 ELSE "QuotaCounter"."count" + 1 END,
  "expiresAt" = CASE WHEN "QuotaCounter"."expiresAt" <= NOW() THEN $2 ELSE "QuotaCounter"."expiresAt" END
RETURNING "count", "expiresAt";
```

提供三个极简 API：
1. **`consumeQuota(key, limit, windowMs)`** → 返回 `{ allowed: boolean; count: number; remaining: number }`。
2. **`checkRateLimit(key, limit, windowMs)`** → `!allowed` 时抛出 `fail(429, "rate_limited", "操作太频繁，请稍后再试")`，直接替换 `sms/send`、`bookings`、`agent/chat` 3 处内存限流。
3. **`checkDailyAiQuota(userId, sceneId, limit)`** → 使用上海时区当日日期做桶键 `ai:day:<YYYY-MM-DD>:<sceneId>:<userId>`（TTL 25h），超限时返回 `false`，由 `chat.ts` **静默切入 `runFallback`** 并在 `AgentTrace.fallbackReason` 记 `"daily_quota"`。
4. **`purgeExpiredQuotas()`** → `DELETE FROM "QuotaCounter" WHERE "expiresAt" <= NOW()`，挂载到 [tick/route.ts](file:///home/antigravity/StevenJiang2015/yintan-barber/src/app/api/cron/tick/route.ts)。

#### 2.3 `src/core/media.ts`（兼容 `core/images.ts`）
- `imageUrl(key, width = 400, label?)`：保留现有全部行为（外部 `http(s)` 替换 `w`、OSS `IMAGE_BASE_URL` 拼 `?x-oss-process=image/resize,w_${width}/format,webp`、占位图 `/api/placeholder`）。
- `imagePresetUrl(key, preset: "thumb" | "detail" | "full", label?)`：统一分级（`thumb=360`、`detail=750`、`full=1440`），消灭魔法数字。
- `videoUrl(key)` & `videoPosterUrl(posterKey, fallbackKey?, label?)`：统一基于 `MEDIA_BASE_URL || IMAGE_BASE_URL` 输出直链，**绝不经过 Next.js 服务端代理**；`posterKey` 复用 `imagePresetUrl(..., "thumb")`。
- [images.ts](file:///home/antigravity/StevenJiang2015/yintan-barber/src/core/images.ts) 简化为 `export { imageUrl } from "./media";`，现有全仓库引用零破坏。

---

### 模块 3：`src/core/llm/` 与 `src/core/rag/`

#### 3.1 `src/core/llm/`（单例 + 双档路由 + Embedding + Trace）
- **[env.ts](file:///home/antigravity/StevenJiang2015/yintan-barber/src/core/env.ts) 新增可选变量**（全带安全默认值，不破坏现有 `.env`）：
  - `LLM_FAST_MODEL`（默认 `"qwen-turbo"`）
  - `LLM_EMBED_MODEL`（默认 `"text-embedding-v3"`）
  - `LLM_EMBED_DIMENSIONS`（默认 `512`）
  - `AI_DAILY_QUOTA`（默认 `30`，设为 `0` 表示不限制）
  - `MEDIA_BASE_URL`（默认 `""`，回退 `IMAGE_BASE_URL`）
- **`client.ts`**：
  - 模块级缓存 OpenAI 单例（按 `apiKey + baseURL` 懒初始化，避免每轮请求重建连接池）。
  - `resolveModel(tier: "fast" | "main")`: `"fast"` → `LLM_FAST_MODEL`，`"main"` → `LLM_MODEL`。
  - `isLlmEnabled()`: `LLM_MODE === "dashscope" && Boolean(DASHSCOPE_API_KEY)`。
  - `embedTexts(texts: string[])`: 批量（每批 ≤ 10 条，兼容百炼限制）调用 `client.embeddings.create({ model, input, dimensions })`；`!isLlmEnabled()` 时返回空数组集合供 RAG 走纯 Bigram 降级。
  - `estimateCostMicroCny(model, usage)`: 内置主流通义模型每百万 Token 单价表（input / cached_input / output），单位**微元（1 元 = 1,000,000 微元）**，整型入库无浮点误差。
- **`trace.ts`**：
  - `recordAgentTrace(input)`: 写入 `AgentTrace` 表，内部 `try/catch` 吞掉异常仅打 warn 日志，确保观测故障永不影响用户对话。

#### 3.2 `src/core/rag/`（纯 TS 混合检索 + 可替换底层）
保持模块极其精简（3 个文件，合计 ~250 行）：
- **`chunk.ts`**：
  - `hashContent(raw: string)`: `sha256` 十六进制，用于增量跳过未改文档。
  - `splitMarkdown(raw: string, maxChars = 300)`: 按 Markdown `## / ###` 标题分段，保留每段 `heading`，超长段落按句号/换行平滑切分并带 ~30 字重叠，保证切片语义完整且严格控 Token。
  - `chineseBigrams(text: string)`: 抽取连续汉字二元组 + 英文/数字词元（小写），零分词库依赖，对中文地名、小区名、配套词（如「供暖」「早市」「医院」「海景」）召回极准。
- **`ingest.ts`**：
  - `ingestKnowledgeDoc(input: { sceneId, slug, title, content, cityId?, districtId?, communityId?, category?, tags? })`：
    1. 计算 `contentHash`；若 `(sceneId, slug)` 已有且哈希相同直接返回 `{ skipped: true }`；
    2. 切分切片并批量调用 `embedTexts`（mock 模式下写入空数组 `[]`）；
    3. 单事务内 `upsert KnowledgeDoc` + 删旧建新 `KnowledgeChunk`。
- **`search.ts`**：
  - 定义极薄的 **`ChunkRetriever` 接口**（`fetchCandidates(filter): Promise<IndexedChunk[]>`），默认实现 `pgFloatChunkRetriever` 按强过滤条件（`sceneId` 必填 + 可选 `cityId / districtId / communityId / category`）查库；未来 Phase 3 切 `pgvector` 只需替换此 retriever 实现。
  - **混合打分算法**：
    - 当 `queryEmbedding.length > 0` 且候选切片含向量时：计算余弦相似度 `cosScore`（归入 `[0, 1]`）与 Bigram 覆盖率 `lexScore`，按 RRF（`k = 40`）加权融合（向量权重 `0.65` + 词法权重 `0.35`），同时保留归一化置信度分用于 `minScore` 门控；
    - 当处于 `mock` / 无 API Key 模式时：自动降级为纯 Bigram 词法检索（返回明确分数，同样支持 `minScore` 门控），保证本地开发与 CI 100% 确定性可测。
  - 返回 `{ grounded: boolean; topScore: number; hits: RagHit[] }`——当 `topScore < minScore`（默认 `0.22`）时 `grounded = false`，直接支撑 **V4a RAG 依据门控**。

---

### 模块 4：单体 Agent v2 运行时升级（`src/core/agent/`）

#### 4.1 `tool.ts` 与 `scene.ts`（向后兼容增量契约）
- **`ToolKind = "read" | "draft" | "propose"`**（物理禁止 `"write"`）。
- **`ToolOutput<TCard>`** 新增可选字段：
  ```ts
  facts?: {
    amountsCents?: number[];     // 本轮工具返回的精确金额（分），如 [432000, 7200]
    discountLabels?: string[];   // 本轮工具返回的折扣标签，如 ["7.2折", "9折"]
    entityNames?: string[];      // 已核实实体名（预留扩展）
  };
  ```
- **`TurnWriter<TCard>`** 新增 `status(message: string): void`（发出 `{ t: "status", d }` 进度提示）。
- **`Scene` 接口增量可选扩展**（全部可选，现有 `haircutScene` 零破坏）：
  - `resolveScope?(raw?: Record<string, string | undefined>): SceneScope`（默认 `{ scopeKey: "default" }`）
  - `loadContext(user: User, slots: TSlots, scope?: SceneScope): Promise<Ctx>`
  - `buildPromptParts?(ctx: Ctx): { staticPrefix: string; dynamicTail: string }`（未提供时回退到 `systemPrompt(ctx)`）
  - `tryFastPath?(ctx: Ctx, text: string, out: TurnWriter<TCard>): Promise<boolean>`
  - `selectModelTier?(ctx: Ctx, text: string): "fast" | "main"`
  - `bootstrap?(user: User, scope: SceneScope): Promise<unknown>`

#### 4.2 `context.ts`（五层记忆拼装 + Token 预算 + 异步摘要）
- `buildContextMessages({ scene, ctx, conversationId, summary, currentText, maxHistory = 8, maxCharsBudget = 6000 })`：
  1. **System 消息**：优先用 `scene.buildPromptParts(ctx)` 拼为 `[staticPrefix, summarySection?, dynamicTail]`——**静态前缀严格固定在最前以吃满百炼 Prompt Cache**，动态记忆与阶段提示放最末；
  2. **历史窗口**：取最近 `maxHistory`（默认 8）条消息，超预算从最老一条逐条裁剪（保障最新上下文与当前提问永不被裁）；
  3. 仅当最后一条不是当前用户消息时补入 `currentText`。
- `maybeRefreshSummary(conversationId, sceneId)`：
  - 统计消息数，仅在累计消息数达到阈值（如 `>= 12` 且是 6 的倍数）且 `isLlmEnabled()` 时，用 `fast` 模型生成 ≤ 200 字对话摘要写回 `Conversation.summary`；
  - 通过 `chat.ts` 注入的 `scheduleBackground`（在 Next.js Route 中传 `after`，在单测中为无操作/可选回调）异步执行，**零首字延迟增加**。

#### 4.3 `verify.ts`（V5a 确定性事实账本核验）
- 纯函数 `verifyTurnFacts(replyText: string, ledger: FactLedger): FactCheckResult`（零外部依赖、`< 1ms`）：
  1. 若本轮工具未登记任何 `amountsCents` 与 `discountLabels`，直接返回 `{ ok: true, mismatches: [] }`；
  2. 正则提取回复文本中的金额数字（如 `¥4320`、`4,320元`、`150/晚`、`128万`）与折扣表达（如 `7.2折`、`85折`、`九折`）；
  3. 将金额统一换算为「分」并与账本 `amountsCents`（允许四舍五入 ±100 分即 ±1 元容差，兼容“约 144 元/天”）比对；折扣统一归一为小数率（如 `0.72`、`0.85`、`0.9`）比对；
  4. 任何无法在账本中溯源的金额/折扣记入 `mismatches`，触发：
     - `AgentTrace.factCheckMismatch = true`；
     - 在本轮回复末尾确定性追加轻量提示：`"\n\n（注：具体价格与折扣请以上方卡片核算为准）"`（流式不闪退，零额外 LLM 延迟）。

#### 4.4 `runner.ts`（单体 Agent v2 核心循环）
严格保持简洁可读（目标 ≤ 260 行）：
1. **多通道路由**：
   - `runSceneAction` → 确定性动作通道（`channel: "action"`）
   - `runSceneText` → 依次经过 `interceptText` → `tryFastPath`（`channel: "fast_path"`）→ 检查日配额与 `isLlmEnabled()` → `runSceneLLM`（`channel: "llm"`）→ 异常/超额/mock 切 `runFallback`（`channel: "fallback"`）。
2. **工具分类调度**：
   - 单轮模型返回多个 `tool_calls` 时，按 **`draft`（顺序，写 `ctx.slots` 并发安全）→ `read`（`Promise.allSettled` 并发，单工具 8s 超时）→ `propose`（顺序）** 执行；
   - 收集所有工具返回的 `facts` 汇入本轮 `FactLedger`，记录 `toolTrace`（工具名、耗时、ok）持久化到 `Message.meta.toolTrace`。
3. **LLM 调用护栏**：
   - 统一 `temperature: 0.3`、`max_tokens: 450`、`stream_options: { include_usage: true }`，精准统计 `promptTokens`、`cachedTokens`（`prompt_tokens_details.cached_tokens`）、`completionTokens`、`ttftMs`；
   - **终轮收尾保护**：当 `round === MAX_TOOL_ROUNDS - 1` 时强制传 `tool_choice: "none"`，根除第 4 轮静默截断；
   - **快模型容错升档**：若选用 `"fast"` 模型且连续出现 2 次工具参数 Zod 错误，自动在剩余轮次无缝切换为 `"main"` 模型；
   - **无撕裂流式降级**：若 `runSceneLLM` 在已经流式输出过文字后抛出异常，先发 `{ t: "reset" }` 清空前端半截气泡，再切入 `runFallback`。

---

### 模块 5：前端通用壳层去理发化、`bootstrap` 接口与 ESLint 守卫

#### 5.1 通用 `CardHandlers`（[src/components/cards/types.ts](file:///home/antigravity/StevenJiang2015/yintan-barber/src/components/cards/types.ts)）
彻底移除所有理发专属回调，收口为 7 个通用成员：

```ts
export type BootstrapUser = {
  id: string;
  hasPhone: boolean;
  phoneMasked?: string;
  wechat: boolean;
};

export type BootstrapEnvelope<TData = Record<string, unknown>> = {
  scene: string;
  scopeKey: string;
  user: BootstrapUser;
  demo: boolean;
  smsMock: boolean;
  data: TData;
};

export type CardHandlers = {
  bootstrap: BootstrapEnvelope<unknown> | null;
  busy: boolean;
  sendText: (text: string) => void;
  sendAction: (action: unknown, optimisticUserBubble: Omit<ChatMessage, "id" | "createdAt">) => void;
  onCommitted: (messages: ChatMessage[]) => void;
  refresh: () => void;
  navigate: (href: string) => void;
};
```

> **理发 3 个卡片组件的微调（总计 ~15 行）**：
> - `StyleCards.tsx`: `h.onPick(s)` → `h.sendAction({ type: "pick_style", styleId: s.id }, { role: "user", cards: [{ type: "picked_style", style: s }] })`；`h.openGallery(g)` → `h.navigate(g ? `/gallery?g=${g}` : "/gallery")`。
> - `SlotPickerCard.tsx`: `h.onPickSlot(...)` → `h.sendAction({ type: "pick_slot", ... }, { role: "user", content: ... })`。
> - `BookingCards.tsx`: 读取 `h.bootstrap?.user` / `(h.bootstrap?.data as HaircutBootstrapData)?.shop`，提交成功调 `h.onCommitted(res.messages)`。
> - 同步更新 [booking-card.test.tsx](file:///home/antigravity/StevenJiang2015/yintan-barber/scripts/booking-card.test.tsx) 保持 100% 绿灯。

#### 5.2 `SceneClientConfig` 与通用 `ChatApp` 壳层
在 `src/components/chat/types.ts` 定义极简客户端扩展点（每个场景实现 1 个小文件，如 `src/scenes/haircut/ui/client.tsx`，注册进 [src/scenes/ui.ts](file:///home/antigravity/StevenJiang2015/yintan-barber/src/scenes/ui.ts)）：

```ts
export interface SceneClientConfig<TData = unknown> {
  readonly id: string;
  readonly defaultSuggestions: readonly string[];
  /** 解析当前 URL 参数为透传给 bootstrap/chat/history 的 scope 对象 */
  parseScope?(params: URLSearchParams): Record<string, string>;
  /** 匹配特殊全屏面板（如理发的 ?m= / ?mb= 商家模式），返回 null 表示正常聊天 */
  renderOverlayMode?(params: URLSearchParams): ReactNode | null;
  /** 渲染顶部标题栏 */
  renderHeader(ctx: { data: TData; busy: boolean; sendAction: CardHandlers["sendAction"]; onReset: () => void }): ReactNode;
  /** 可选：顶栏下方紧凑状态条（如理发的进行中预约条） */
  renderStatusBanner?(ctx: { data: TData; busy: boolean; sendAction: CardHandlers["sendAction"] }): ReactNode | null;
  /** 构建对话流首条欢迎消息（及 URL 附加卡片，如理发 ?r= 评价卡） */
  buildInitialMessages(ctx: { data: TData; params: URLSearchParams; messages: ChatMessage[] }): ChatMessage[];
  /** 快捷指令点击映射（未命中则默认 sendText） */
  handleSuggestion?(label: string, ctx: { sendText: CardHandlers["sendText"]; sendAction: CardHandlers["sendAction"]; navigate: CardHandlers["navigate"] }): boolean;
  /** 可选副作用钩子（如理发图库 sessionStorage 回传选款监听） */
  useSceneEffects?(ctx: { ready: boolean; sendAction: CardHandlers["sendAction"] }): void;
}
```

- `ChatApp({ sceneId }: { sceneId: string })`：完全不知道「理发」「门店」「发型」为何物，只负责：
  1. 拉取 `/api/scenes/${sceneId}/bootstrap` 与 `/api/chat/history?scene=${sceneId}&scope=...`；
  2. 15 秒可见轮询 + 流式处理 `text / card / status / reset / suggest / error / done`；
  3. 组装通用 `CardHandlers` 并渲染 `Header + StatusBanner + MessageList + Composer`。
- `MessageList.tsx`：
  - 将原 `picked_style` 特判替换为通用判断：`const cardOnly = !m.content && !!m.cards?.length;`；
  - 新增 `statusText` 渲染（工具检索时显示细腻的脉冲状态提示，收到首个正文 token 或完成时自动清除）。

#### 5.3 `/api/scenes/[scene]/bootstrap` 与 `/api/session` 兼容
- 新增 `GET /api/scenes/[scene]/bootstrap`：解析 `scene` + 查询参数 `scope`，调用 `scene.bootstrap(user, scope)` 返回标准 `BootstrapEnvelope`；
- [src/app/api/session/route.ts](file:///home/antigravity/StevenJiang2015/yintan-barber/src/app/api/session/route.ts) 复用理发 `buildHaircutBootstrapData(user)`，保持原有扁平 JSON 响应结构不变，保障 `smoke.mjs` 与 `MerchantPanel.tsx` 零回归。

#### 5.4 ESLint 分层硬约束（[eslint.config.mjs](file:///home/antigravity/StevenJiang2015/yintan-barber/eslint.config.mjs)）
新增规则：禁止 `src/components/**` 直接引用任意场景内部文件（只允许引用 `@/scenes/cards` 和 `@/scenes/ui` 两个聚合出口）：

```js
{
  files: ["src/components/**/*.{ts,tsx}"],
  rules: {
    "no-restricted-imports": [
      "error",
      {
        patterns: [
          {
            regex: "^@/scenes/[^/]+/",
            message: "src/components 不能直接引用具体场景内部实现；请通过 SceneClientConfig、CardHandlers 或 @/scenes/ui 注册表解耦。",
          },
        ],
      },
    ],
  },
}
```

---

## 四、分步实施顺序与验收门禁

为保证每一步都可独立验证、随时回滚，按 5 个原子步骤落地：

1. **Step 1（数据与底层基础）**：修改 `prisma/schema.prisma` + 生成并执行迁移；落地 `env.ts`、`media.ts`/`images.ts`、`provider.ts`、`quota.ts`（同步替换 3 处 `rateLimit` + `/api/cron/tick` 清理）。
2. **Step 2（`core/llm` 与 `core/rag`）**：落地 `core/llm/*`（单例、双档路由、embed、成本计算、AgentTrace）与 `core/rag/*`（Markdown 切片、sha256 增量入库、混合 RRF 与 mock 降级）。
3. **Step 3（单体 Agent v2 运行时）**：升级 `cards.ts`、`conversation.ts`、`scene.ts`、`tool.ts`；新增 `context.ts`、`verify.ts`；升级 `runner.ts`、`chat.ts`、`api/chat/route.ts`、`api/chat/history/route.ts`、`haircut/index.ts`、`haircut/tools.ts`。
4. **Step 4（前端壳层解耦 + Bootstrap + ESLint）**：新增 `api/scenes/[scene]/bootstrap`、改造 `api/session`、通用化 `CardHandlers`/`KnowledgeSourcesCard`/`ChatApp`/`MessageList`/`Splash`、落地 `haircut/ui/client.tsx` 与 3 个理发卡片微调、补齐 `eslint.config.mjs` 规则。
5. **Step 5（全量测试与回归验收）**：
   - 新增 `scripts/phase0.test.ts` 覆盖：`core/rag` 混合检索与 mock 降级、`verify.ts` V5a 数字/折扣核验（含容差与矛盾检测）、`runner.ts` v2（`draft` 顺序 + `read` 并发、终轮 `tool_choice:"none"`、`reset` 洁净降级、快模型升档）、`context.ts` 预算裁剪、`provider.ts` 越权拦截逻辑；
   - 跑通全量验证门禁：`npm run typecheck`、`npm run lint`、`npm run test:scene`、`npm run test:ui`、新增 `phase0` 单测，以及带本地 PG 的 `npm run smoke` 端到端冒烟测试。
