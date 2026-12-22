# 房产场景 AI 视频/图文极速录房设计规格（`scenes/rental`）

> 本文档为 [`RENTAL_VIEWING_DESIGN.md`](./RENTAL_VIEWING_DESIGN.md) 的增量实施规格，定义**商户在微信 H5 工作台上传实拍看房视频（可选附多图与补充文案）**以及**离线批量导入本地视频文件**的统一 AI 录房方案。
> 核心原则延续本仓库铁律：**AI 提议 + 人类确认 + 确定性代码执行**、**严禁 Next.js 服务端代理音视频流量**、**单向依赖边界（`app/ → scenes/ → core/`）**。

---

## 一、设计目标与边界

### 1.1 解决什么问题
- 旅居与二手房小微中介的日常工作习惯是**现场边拍视频边口播讲房**（30 秒–2 分钟），最抗拒在电脑后台填 20 个表单字段。
- 通过上传**同一条实拍视频**，一次完成三件事：
  1. 视频与首帧封面作为正式 `PropertyMedia` 上架（零重复上传）；
  2. 云端提取视频音频转写（ASR），无声/纯 BGM 时自动走关键帧视觉（VLM）兜底，再由大模型结构化抽取房源字段、卖点与 `aiSummary`；
  3. 生成待确认草稿并标红缺失/价格字段，中介在手机上 **10 秒核对确认即可上架**，同时自动重算房源向量进入 AI 选房检索。

### 1.2 明确边界（本期做什么 / 不做什么）
- **本期做**：
  - 微信 H5 商户工作台统一极速录房入口（支持“1 视频 + 可选多图 + 可选补充说明”，也支持“纯朋友圈文案/图文”跳过 ASR 秒出草稿）；
  - 阿里云 OSS 客户端直传签名 + OSS 原生视频截帧封面（**ECS/Next.js 零 `ffmpeg`、零大文件流量中转**）；
  - 复用 [`src/core/jobs.ts`](../../src/core/jobs.ts) 异步解析队列（切出微信不丢单，完成后通知回来确认）；
  - 商户移动工作台极简“我的房源”管理（一键上下架、一键改价、复制私域链接）；
  - 离线批量 CLI `scripts/rental-video-import.ts`（用于冷启动帮熟人中介一次性初始化 20 套房，底层 100% 复用同一解析管线）；
  - 全链路 `mock` 模式（本地开发与 CI 零 OSS/百炼 Key 即可完整跑通）。
- **本期不做**：
  - 不做 PC 端重型房产 ERP 后台；
  - 不做 AI 全自动跳过人工直接上架（防止口音/听错导致假价格对外展示）；
  - 不接个人微信 RPA 或微信公众号聊天窗口传视频（公众号窗口有 10MB 硬上限）；
  - 不做视频在线剪辑、加水印或自建转码集群（后续有量再按需开启 OSS IMM/MPS 转码）。

### 1.3 当前仓库代码现状盘点（上下游已全部落地并打通）

> **更新（2026-12-22）**：上游 AI 视频/文案极速录房管线与下游存储、脱敏口播检索及复合找房重排已全部落地并通过本地自动化测试；上线前仅需在阿里云控制台完成真实 OSS/CDN/RAM/百炼环境配置并实测 1 条真实视频。

1. **已实现部分（上游：AI 自动把实拍视频/文案变成草稿并上架）**
   - **数据模型与迁移**：[`prisma/schema.prisma`](../../prisma/schema.prisma) 已落地 `RentalListingDraft` 表、`RentalDraftStatus` / `RentalDraftExtractionMode` 枚举，以及 `PropertyMedia.transcript` 可选字段（迁移 `20261221160000_rental_listing_draft`、`20261222011000_property_media_transcript`）。
   - **OSS 直传与私有对象签名**：[`src/core/media.ts`](../../src/core/media.ts) 已实现 `signOssPostPolicy`、`signOssGetUrl`（支持 `x-oss-process` 截帧）与 `uploadBufferToOss`，兼容单桶 `OSS_BUCKET` 与可选独立图片桶 `OSS_IMAGE_BUCKET`；单视频上限 **150MB / 5 分钟**。为对齐现网视频 CDN 护栏，视频直传至私有 `providers/{providerId}/videos/`，前端 `<video>+<canvas>` 自动抽首帧封面及附带图片直传至 `providers/{providerId}/posters/`。
   - **多模态抽取与异步任务**：[`src/core/llm/media-ai.ts`](../../src/core/llm/media-ai.ts) 已实现百炼 `paraformer-v2` 音频转写与 `qwen-vl-plus` 无声视频关键帧视觉兜底；[`src/scenes/rental/domain/draft-extract.ts`](../../src/scenes/rental/domain/draft-extract.ts) 与 `rental.extract_listing_draft`（[`src/scenes/rental/domain/handlers.ts`](../../src/scenes/rental/domain/handlers.ts)）已实现 `TEXT_ONLY / ASR / ASR_PLUS_NOTE / VLM_FALLBACK` 四路抽取、`missingFields` 确定性判定、`DISCARDED` 防回写与全链路本地 `mock` 模式。
   - **草稿核对发布与商户工作台**：已落地 `/api/rental/uploads/sign`、`/api/rental/drafts/*`、`/api/rental/merchant/properties/*`、`/api/rental/merchant/overview` 与 `/api/rental/merchant/staff/*`；[`MerchantPanel.tsx`](../../src/scenes/rental/ui/MerchantPanel.tsx) 已升级为 4 Tab（`订单` / `房源` / `锁档` / `顾问`）+ 顶部套餐用量条，并交付离线批量导入 CLI [`scripts/rental-video-import.ts`](../../scripts/rental-video-import.ts)。

2. **已实现部分（下游：数据存储 + 向量与脱敏口播检索融合）**
   - **数据库资产模型**：`PropertyMedia` 包含 `caption`、`aiSummary`、`transcript`（经脱敏清洗、不下发前端卡片）与 `moderationStatus`。
   - **共享事务内核与向量刷新**：[`src/scenes/rental/domain/import.ts`](../../src/scenes/rental/domain/import.ts) 将事务核心抽离为 `upsertRentalBundleTx()`，供 `importRentalBundle()` 与 `publishListingDraft()` 共同调用（含 `Provider` 行锁、套餐 `activeProperties` / `LAPSED` 校验与私有视频前缀校验），发布后自动调用 `refreshPropertyEmbeddings()` 刷新向量。
   - **RAG 语义画像与口播检索**：[`src/scenes/rental/domain/media.ts`](../../src/scenes/rental/domain/media.ts) 的 `buildPropertySearchText()` 融合 `caption + aiSummary + transcript`（严格剔除价格、电话与档期）；[`discovery.ts`](../../src/scenes/rental/domain/discovery.ts) 的 `rerankProperties()` 在口播独有词命中时以 `视频口播提及「…」` 透出推荐理由（详见第十章）。
   - **向量全量同步脚本**：[`scripts/kb-sync.ts`](../../scripts/kb-sync.ts) 全量刷新房源向量时同步读取 `caption`、`aiSummary` 与 `transcript`。

3. **闭环衔接说明**：商家上传一条实拍视频（≤150MB、≤5 分钟），系统自动抽口播/画面生成 `mediaAiSummary`、`transcript` 与房源草稿；商家 10 秒核对确认上架时，发布接口将 `mediaAiSummary` 写入 `PropertyMedia.aiSummary`、将脱敏后的 `transcript` 写入 `PropertyMedia.transcript`，并经由共用的 `upsertRentalBundleTx()`、`refreshPropertyEmbeddings()` 与 `buildPropertySearchText()`，已完整打通「实拍视频上传 → 音频/画面自动理解 → AI 选房语义与口播检索」全链路闭环。

---

## 二、端到端架构与模块分层

```mermaid
flowchart TB
  subgraph Entry["统一双入口"]
    H5["微信 H5 商户工作台（MerchantPanel）<br/>选 1 视频 + 可选多图 + 补充文案"]
    CLI["离线批量 CLI<br/>scripts/rental-video-import.ts"]
  end

  subgraph API["Next.js Route Handlers（app/api/rental/*）"]
    SIGN["POST /api/rental/uploads/sign<br/>校验 Provider 权限 + 签发 OSS 直传凭证"]
    DRAFTS["/api/rental/drafts/*<br/>建草稿 / 查询 / 修改 / 重试 / 发布 / 删除"]
    MPROP["/api/rental/merchant/properties/*<br/>我的房源：列表 / 一键上下架 / 改价"]
  end

  subgraph OSS["阿里云 OSS（业务隔离路径）"]
    BUCKET["providers/{providerId}/drafts/{yyyyMM}/{uuid}.{ext}<br/>自动首帧封面：video/snapshot,t_1000,f_jpg,w_750,m_fast"]
  end

  subgraph CORE["src/core 通用能力增量"]
    MEDIA["core/media.ts<br/>OSS PostPolicy / Put 签名 + 截帧 URL + 临时读签名"]
    LLM["core/llm/media-ai.ts<br/>百炼 ASR（paraformer-v2）+ VLM（qwen-vl-plus）+ mock"]
    JOBS["core/jobs.ts<br/>SKIP LOCKED 队列 + 5 分钟崩溃回收 + 指数退避"]
  end

  subgraph SCENE["src/scenes/rental 领域插件"]
    EX["domain/draft-extract.ts<br/>注入本城 Community 主表 + 抽取 + missingFields 判定"]
    PUB["domain/draft-publish.ts<br/>强校验 + 复用 importRentalBundle() 幂等上架"]
    HAND["domain/handlers.ts<br/>注册 rental.extract_listing_draft 任务处理器"]
  end

  H5 & CLI --> SIGN --> BUCKET
  H5 & CLI --> DRAFTS
  DRAFTS --> JOBS --> HAND --> EX
  EX --> MEDIA & LLM
  DRAFTS --> PUB --> MEDIA
  H5 --> MPROP
```

### 分层合规检查（遵循 [`eslint.config.mjs`](../../eslint.config.mjs)）
- `src/core/media.ts`、`src/core/llm/media-ai.ts` **完全不感知房产业务**，只提供通用的 OSS 直传签名/只读签名/截帧 URL、云端 ASR 转写、VLM 多图理解；
- 所有房产字段 Schema、小区主表对齐、草稿发布逻辑全部收口在 `src/scenes/rental/domain/`；
- 所有 Route Handler 严守「先读资源拿 `providerId`，再调 [`assertProviderAccess`](../../src/core/provider.ts) 鉴权，越权记 [`AuditLog`](../../prisma/schema.prisma) 抛 403」。

---

## 三、数据模型与环境变量扩展

### 3.1 Prisma 新增模型（`prisma/schema.prisma`）

独立的 `RentalListingDraft` 表避免未完整草稿破坏 `Property` 的强约束外键与 `saleConfig/rentConfig` 校验规则：

```prisma
enum RentalDraftStatus {
  QUEUED      // 已入队等待解析（刚传完 OSS 或触发重试）
  EXTRACTING  // 异步 Worker 正在执行 ASR / VLM / 结构化抽取
  READY       // 解析完成，等待中介核对标红字段并确认上架
  FAILED      // 解析异常（超时/无可用内容/模型错误），支持补充说明后重试
  PUBLISHED   // 已确认上架，不可再编辑或重复发布
  DISCARDED   // 中介主动废弃（软删，便于后续清理未关联 OSS 孤儿文件）
}

enum RentalDraftExtractionMode {
  TEXT_ONLY      // 仅粘贴朋友圈/文字说明，未传视频（跳过 ASR）
  ASR            // 纯视频音频转写 + LLM 抽取
  ASR_PLUS_NOTE  // 视频音频转写 + 中介文字补充说明（文字优先级高于口播）
  VLM_FALLBACK   // 视频无声或有效口播 < 20 字，走 OSS 关键帧 + qwen-vl 兜底
}

/// 商户极速录房草稿（视频/图文/文案异步 AI 抽取 → 人工核对 → 幂等发布为 Property）
model RentalListingDraft {
  id                  String                     @id @default(cuid())
  providerId          String
  provider            Provider                   @relation(fields: [providerId], references: [id], onDelete: Cascade)
  createdByUserId     String
  cityId              String                     @default("yintan")
  status              RentalDraftStatus          @default(QUEUED)
  extractionMode      RentalDraftExtractionMode?
  sourceType          String                     @default("h5") // h5 | cli
  /// 主实拍视频 OSS 对象 key（纯文案录房时为 null）
  videoKey            String?
  /// OSS 截帧或首张图片作为默认封面 key
  posterKey           String?
  videoDurationSec    Int?
  videoWidth          Int?
  videoHeight         Int?
  /// 上传时附带的多张实拍图片 OSS key 列表
  extraImageKeys      String[]                   @default([])
  /// 中介上传时顺手填写的补充说明或粘贴的朋友圈文案
  merchantNote        String?
  /// ASR 原始转写全文（供确认页折叠核对）
  transcript          String?
  /// 半结构化抽取结果 + 缺失/存疑字段 + 原话价格摘录（见 3.2 DraftPayload）
  draftPayload        Json                       @default("{}")
  /// 本次抽取累计成本估算（微元）与耗时（ms）
  costMicroCny        Int                        @default(0)
  extractMs           Int?
  errorMessage        String?
  /// 正式发布后回填的 Property.id（唯一约束保障防重发布幂等）
  publishedPropertyId String?                    @unique
  publishedAt         DateTime?                  @db.Timestamptz(3)
  createdAt           DateTime                   @default(now()) @db.Timestamptz(3)
  updatedAt           DateTime                   @updatedAt @db.Timestamptz(3)

  @@index([providerId, status, createdAt])
  @@index([status, updatedAt])
}
```

### 3.2 `draftPayload` JSON 结构契约

```ts
export type RentalDraftPayload = {
  // ── 抽取出的房源候选字段（均允许 null/缺省，发布前再做强校验）──
  communityId?: string | null;       // 必须命中本城 Community.id，否则为 null
  communityMention?: string | null;  // 模型从口播/文案里听到的原始小区叫法（便于人工对照）
  title?: string | null;
  subtitle?: string | null;
  layout?: string | null;            // 如 "2室1厅1卫"
  bedrooms?: number | null;
  areaSqm?: number | null;
  floorInfo?: string | null;         // 如 "中楼层/18层"
  hasElevator?: boolean | null;
  orientation?: string | null;       // 如 "南北通透" / "朝南"
  seaView?: boolean | null;
  maxGuests?: number | null;
  amenities?: string[];
  highlights?: string[];
  description?: string | null;

  saleEnabled?: boolean;
  saleConfig?: {
    listPriceWan?: number | null;
    propertyRights?: string;
    taxNote?: string;
    negotiable?: boolean;
  } | null;

  rentEnabled?: boolean;
  rentConfig?: {
    baseDailyCents?: number | null;
    minStayDays?: number;
    depositCents?: number;
    utilityNote?: string;
    seasonalDailyRates?: Array<{ name: string; months: number[]; dailyCents: number }>;
    durationDiscounts?: Array<{ minDays: number; rate: number; label: string }>;
  } | null;

  // ── 媒体语义增强（确认上架时写入 PropertyMedia.caption / aiSummary）──
  mediaCaption?: string | null;
  mediaAiSummary?: string | null;

  // ── 人工核对辅助元数据（前端据此高亮标红/标黄）──
  missingFields: string[];           // 如 ["communityId", "saleConfig.listPriceWan"]
  uncertainFields: string[];         // 模型低置信字段，如 ["areaSqm", "floorInfo"]
  priceQuotes: string[];             // 原话摘录，如 ["业主急售十六万八，夏天短租两百六"]
};
```

### 3.3 新增环境变量（`src/core/env.ts`）

在现有 `env.ts` 基础上新增 OSS 直传与多模态模型配置（默认值确保本地 `mock` 零配置可跑）：

```env
# OSS 直传与服务端签名（未配置 OSS_BUCKET 时自动走本地 mock 上传模式）
OSS_REGION=oss-cn-qingdao
OSS_BUCKET=
OSS_ENDPOINT=
OSS_ACCESS_KEY_ID=
OSS_ACCESS_KEY_SECRET=
# 前端/客户端展示用的公网 CDN 加速域名（沿用现有 MEDIA_BASE_URL / IMAGE_BASE_URL）
MEDIA_BASE_URL=https://media.example.com

# 百炼多模态模型（沿用 DASHSCOPE_API_KEY）
LLM_ASR_MODEL=paraformer-v2
LLM_VLM_MODEL=qwen-vl-plus
```

---

## 四、草稿状态机设计

### 4.1 状态流转图

```mermaid
stateDiagram-v2
  [*] --> QUEUED: 创建草稿 POST /drafts\n(校验 OSS key 归属 + 事务内 enqueue)

  QUEUED --> EXTRACTING: Worker 领取 rental.extract_listing_draft\n(CAS 原子更新 status=EXTRACTING)
  QUEUED --> DISCARDED: 中介取消/删除 DELETE /drafts/:id

  EXTRACTING --> READY: ASR/VLM + LLM 抽取成功\n(写入 draftPayload + 通知中介)
  EXTRACTING --> FAILED: 转写失败 / 远端超时 / 重试耗尽\n(写入 errorMessage)
  EXTRACTING --> QUEUED: 进程崩溃超 5 分钟被 SKIP LOCKED 回收

  READY --> READY: 中介编辑暂存 PATCH /drafts/:id\n(实时重算 missingFields)
  READY --> QUEUED: 中介补充说明并重跑 POST /drafts/:id/retry
  READY --> PUBLISHED: 中介点击确认上架 POST /drafts/:id/publish\n(FOR UPDATE 行锁 + 复用 importRentalBundle)
  READY --> DISCARDED: 中介废弃 DELETE /drafts/:id

  FAILED --> QUEUED: 中介重试/补文案 POST /drafts/:id/retry
  FAILED --> READY: 中介选择不重跑，直接手动补齐保存 PATCH /drafts/:id
  FAILED --> DISCARDED: 中介废弃 DELETE /drafts/:id

  PUBLISHED --> [*]: 终态（禁止再改草稿；后续改动走「我的房源」）
  DISCARDED --> [*]: 终态（定时任务 7 天后清理孤儿草稿视频）
```

### 4.2 关键状态转移约束与并发保护

| 转换 | 触发方 | 守卫条件（Guard） | 并发与幂等策略 |
|---|---|---|---|
| `[*] → QUEUED` | `POST /api/rental/drafts` | `videoKey` 或 `merchantNote` 至少提供一项；所有 OSS key 必须严格匹配前缀 `providers/${providerId}/drafts/`（防止跨商户引用他人视频 key） | 事务内同步写 `RentalListingDraft` 与 `Job(type="rental.extract_listing_draft")`；响应后通过 Next.js `after()` 触发即时消费，`/api/cron/tick` 兜底 |
| `QUEUED → EXTRACTING` | `rental.extract_listing_draft` Handler | 仅当当前状态为 `QUEUED`（或已被崩溃回收的 `EXTRACTING`）才执行；若已被 `DISCARDED` / `PUBLISHED` 直接静默返回 | `updateMany({ where: { id, status: { in: ["QUEUED", "EXTRACTING"] } }, data: { status: "EXTRACTING" } })` |
| `EXTRACTING → READY` | Worker | 抽取结果通过容错 Zod 清洗；允许缺省字段，自动填充 `missingFields` | 若 `videoKey` 为空（纯文案模式），跳过 ASR/VLM 直接走 `qwen-plus`，2–4 秒内进入 `READY` |
| `EXTRACTING → FAILED` | Worker | 百炼 ASR 任务返回 `FAILED`、OSS 读视频 404 或达到 `Job` 最大重试次数 | 将可读中文原因写入 `errorMessage`（如“视频读取失败，请确认上传完成后重试”），绝不暴露内部密钥或堆栈 |
| `READY → PUBLISHED` | `POST /api/rental/drafts/[id]/publish` | 1. 必须处于 `READY`；<br>2. 合并提交字段后必须通过 [`rentalImportPropertySchema`](../../src/scenes/rental/domain/import.ts#L32-L73) 完整校验（小区有效、面积 > 0、租/售至少开一项且价格合法）；<br>3. 若为视频房源，自动用 `posterKey` 或视频截帧作为 `coverPosterKey` | PostgreSQL 事务内 `SELECT ... FOR UPDATE` 锁草稿行；若已 `PUBLISHED` 直接幂等返回已有 `publishedPropertyId`（200）；成功后写 `AuditLog(action="draft.publish")` 并异步重算 `descriptionEmbedding` |
| `任意非 PUBLISHED → DISCARDED` | `DELETE /api/rental/drafts/[id]` | `status !== "PUBLISHED"` | 事务内将草稿标 `DISCARDED`，并调用 [`cancelJobs`](../../src/core/jobs.ts#L19-L24) 作废尚未执行的解析任务 |

---

## 五、REST 接口契约

所有接口统一返回 JSON，错误格式沿用 [`src/core/http.ts`](../../src/core/http.ts)（`{ error: { code, message } }`），所有写操作与跨商户访问拒绝均写入 [`AuditLog`](../../prisma/schema.prisma)。

### 5.1 签发阿里云 OSS 直传凭证：`POST /api/rental/uploads/sign`

- **鉴权**：登录会话 + `assertProviderAccess(providerId, userId, action: "media.upload_sign")`
- **限流**：基于 [`QuotaCounter`](../../prisma/schema.prisma)，单商户每日默认最多签发 60 次视频上传 + 300 次图片上传（防恶意刷流量）。
- **请求体（Zod）**：
```json
{
  "providerId": "prov_yintan_01",
  "kind": "video",
  "mimeType": "video/mp4",
  "sizeBytes": 48234496,
  "filename": "IMG_1024.MP4"
}
```
  - 校验规则：
    - `kind`: `"video" | "image"`
    - `video`：`mimeType` 限 `video/mp4 | video/quicktime | video/webm`，`sizeBytes` ≤ **150 MB**（`157286400`）
    - `image`：`mimeType` 限 `image/jpeg | image/png | image/webp | image/heic`，`sizeBytes` ≤ **15 MB**（`15728640`）
- **响应体（200）**：
```json
{
  "mode": "oss",
  "objectKey": "providers/prov_yintan_01/drafts/202612/cma9x2k1_a1b2c3d4.mp4",
  "upload": {
    "method": "POST",
    "url": "https://yintan-media.oss-cn-qingdao.aliyuncs.com",
    "fields": {
      "key": "providers/prov_yintan_01/drafts/202612/cma9x2k1_a1b2c3d4.mp4",
      "policy": "<base64-policy>",
      "OSSAccessKeyId": "<ram-upload-ak>",
      "signature": "<hmac-sha1-or-v4-sig>",
      "success_action_status": "200",
      "Content-Type": "video/mp4"
    },
    "expiresAt": "2026-12-18T04:47:00.000Z"
  },
  "previewUrl": "https://media.example.com/providers/prov_yintan_01/drafts/202612/cma9x2k1_a1b2c3d4.mp4",
  "posterKey": "providers/prov_yintan_01/drafts/202612/cma9x2k1_a1b2c3d4.mp4?x-oss-process=video/snapshot,t_1000,f_jpg,w_750,m_fast"
}
```
  - **为什么选用 PostObject Policy 而不是裸 PUT**：PostObject Policy 可在服务端把 `content-length-range`（如 `[1, 157286400]`）、精确 `key`、以及 `Content-Type` 全部写死进签名策略，客户端无法篡改路径覆盖别人文件，也无法超传 1GB 大文件；超过 50MB 弱网场景可在 Phase 2 扩展 STS 临时凭证走 `multipartUpload`。
  - **本地 `mock` 模式**：未配置 `OSS_BUCKET` 时返回 `{ mode: "mock", objectKey: "mock/providers/...", upload: null }`，前端直接跳过网络上传进入建草稿流程。

---

### 5.2 创建极速录房草稿并入队解析：`POST /api/rental/drafts`

- **鉴权**：`assertProviderAccess(providerId, userId, action: "draft.create")`
- **请求体（Zod）**：
```json
{
  "providerId": "prov_yintan_01",
  "cityId": "yintan",
  "videoKey": "providers/prov_yintan_01/drafts/202612/cma9x2k1_a1b2c3d4.mp4",
  "posterKey": null,
  "videoDurationSec": 84,
  "videoWidth": 1080,
  "videoHeight": 1920,
  "extraImageKeys": [
    "providers/prov_yintan_01/drafts/202612/cma9x2k1_img1.jpg"
  ],
  "merchantNote": "大庆二区高层南向，业主急售16.8万，夏天日租240",
  "sourceType": "h5"
}
```
  - 强校验：
    - `videoKey` 与 `merchantNote` 至少提供其一；
    - 所有 `videoKey` / `extraImageKeys` 必须以 `providers/${providerId}/drafts/`（或 `mock/providers/${providerId}/`）开头，严防越权注入；
    - `videoDurationSec` 若提供则 ≤ 300 秒（5 分钟）；`extraImageKeys` 最多 9 张。
- **响应体（201）**：
```json
{
  "draft": {
    "id": "drf_01j...",
    "status": "QUEUED",
    "extractionMode": null,
    "videoUrl": "https://media.example.com/...",
    "posterUrl": "https://media.example.com/...?x-oss-process=video/snapshot,t_1000,f_jpg,w_750,m_fast",
    "createdAt": "2026-12-18T04:35:00.000Z"
  }
}
```
  - **即时消费**：接口响应后通过 `after(() => processDueJobs(rentalDraftHandlers, 5))` 秒级启动解析；纯文案模式通常 2–4 秒内即变为 `READY`。

---

### 5.3 查询草稿列表：`GET /api/rental/drafts?providerId=...&status=...`

- **鉴权**：`assertProviderAccess(providerId, userId, action: "draft.list")`
- **查询参数**：
  - `providerId`（必填）
  - `status`（可选，逗号分隔，默认返回 `QUEUED,EXTRACTING,READY,FAILED`；传 `ALL` 含 `PUBLISHED`）
- **响应体（200）**：
```json
{
  "drafts": [
    {
      "id": "drf_01j...",
      "status": "READY",
      "extractionMode": "ASR_PLUS_NOTE",
      "posterUrl": "...",
      "titlePreview": "大庆二区高层海景两居",
      "missingCount": 1,
      "missingFields": ["areaSqm"],
      "errorMessage": null,
      "publishedPropertyId": null,
      "createdAt": "...",
      "updatedAt": "..."
    }
  ]
}
```

---

### 5.4 查询单条草稿详情（确认核对页主接口）：`GET /api/rental/drafts/[id]`

- **鉴权**：先按 `id` 查草稿拿到 `draft.providerId`，再调 `assertProviderAccess(draft.providerId, userId, action: "draft.read")`
- **响应体（200）**：
```json
{
  "draft": {
    "id": "drf_01j...",
    "providerId": "prov_yintan_01",
    "cityId": "yintan",
    "status": "READY",
    "extractionMode": "ASR_PLUS_NOTE",
    "videoUrl": "...",
    "posterUrl": "...",
    "extraImageUrls": ["..."],
    "merchantNote": "...",
    "transcript": "今天给大家看一套大庆二区的高层两室一厅...",
    "draftPayload": {
      "communityId": "comm_daqing_2",
      "communityMention": "大庆二区",
      "title": "大庆二区高层南向海景两居",
      "layout": "2室1厅1卫",
      "bedrooms": 2,
      "areaSqm": null,
      "saleEnabled": true,
      "saleConfig": { "listPriceWan": 16.8, "propertyRights": "70年大产权", "negotiable": true },
      "rentEnabled": true,
      "rentConfig": { "baseDailyCents": 24000, "minStayDays": 2, "depositCents": 100000 },
      "missingFields": ["areaSqm"],
      "uncertainFields": ["floorInfo"],
      "priceQuotes": ["业主急售十六万八", "夏天短租两百四十一天"]
    },
    "errorMessage": null,
    "publishedPropertyId": null
  },
  "communities": [
    { "id": "comm_daqing_2", "districtId": "dist_west", "name": "大庆二区", "districtName": "西区" }
  ]
}
```
  - 随响应直接下发当前城市的 `communities` 轻量列表，供中介在小区未命中时 1 秒下拉选定。

---

### 5.5 暂存/编辑草稿：`PATCH /api/rental/drafts/[id]`

- **鉴权**：先读草稿取 `providerId` → `assertProviderAccess(..., action: "draft.update")`
- **允许状态**：`READY` 或 `FAILED`（允许中介对解析失败的视频直接手填完上架）
- **请求体**：局部更新 `merchantNote`、`extraImageKeys` 或 `draftPayload` 的任意字段；服务端自动重算 `missingFields`，若原为 `FAILED` 且已人工编辑则转为 `READY`。

---

### 5.6 重试解析：`POST /api/rental/drafts/[id]/retry`

- **鉴权**：先读草稿取 `providerId` → `assertProviderAccess(..., action: "draft.retry")`
- **允许状态**：`FAILED` 或 `READY`
- **请求体**：可选 `{ "merchantNote": "补一句：建筑面积78平，12楼带电梯" }`
- **行为**：重置 `status = QUEUED`、`errorMessage = null`，重新入队 `rental.extract_listing_draft` 并触发 `after()` 即时执行。

---

### 5.7 人工确认正式上架：`POST /api/rental/drafts/[id]/publish`

- **鉴权**：先读草稿取 `providerId` → `assertProviderAccess(..., action: "draft.publish")`
- **请求体**：允许附带中介在确认卡最后修改的 `draftPayload` 覆盖项（无需先 PATCH 再 POST，减少一次往返）。
- **服务端确定性执行逻辑**：
  1. 事务内 `SELECT ... FOR UPDATE` 锁定 `RentalListingDraft`；
  2. 若已 `PUBLISHED`，直接返回 `200 { propertyId: draft.publishedPropertyId, alreadyPublished: true }`（天然幂等）；
  3. 合并最终字段，按 `communityId` 查 `Community` 自动补全 `districtId` 与 `cityId`；
  4. 组装标准 [`RentalImportBundle`](../../src/scenes/rental/domain/import.ts#L75-L79)：
     - 若存在 `videoKey`，生成主视频 `PropertyMedia(type: "VIDEO", roomTag: "walkthrough", storageKey: videoKey, posterKey, durationSec, width, height, caption: mediaCaption, aiSummary: mediaAiSummary)`；
     - `extraImageKeys` 依次生成 `PropertyMedia(type: "IMAGE", sort: 1..N)`；
     - 自动创建 1 条默认 `RentalUnit(unitLabel: "默认房型")`；
  5. 复用 [`importRentalBundle`](../../src/scenes/rental/domain/import.ts) 完成 Zod 强校验、落库、更新 `hasVideo/primaryVideoDurationSec`、并重算 `descriptionEmbedding`；
  6. 更新草稿 `status = PUBLISHED, publishedPropertyId, publishedAt = now()`；
  7. 写入 `AuditLog(action: "draft.publish", targetType: "Property", targetId: propertyId)`。
- **错误码**：
  - `400 validation_failed`：缺失必填项（返回具体 `missingFields` 列表供前端聚焦）；
  - `409 invalid_state`：草稿仍在 `QUEUED/EXTRACTING` 或已 `DISCARDED`。

---

### 5.8 废弃草稿：`DELETE /api/rental/drafts/[id]`

- **鉴权**：先读草稿取 `providerId` → `assertProviderAccess(..., action: "draft.discard")`
- **行为**：仅允许非 `PUBLISHED` 状态；标为 `DISCARDED` 并取消未执行 Job，返回 `200 { ok: true }`。

---

### 5.9 配套极简“我的房源”管理接口（补齐日常自助闭环）

为配合“前 20 套代初始化 + 日常一键上下架/改价”的 MVP 闭环，一并新增 2 个极简商户房源接口：

- **`GET /api/rental/merchant/properties?providerId=...`**
  - 返回当前商户的全部 `Property`（含在架/下架状态、售价/日租底价、是否带视频、单套私域分享链接 `/rental?p=<providerId>&prop=<propertyId>`）。
- **`PATCH /api/rental/merchant/properties/[id]`**
  - 先按 `id` 查 `Property` 取 `providerId` → `assertProviderAccess(..., action: "property.quick_update")`；
  - 仅开放 4 个高频安全字段：`active`（一键上下架/标已租已售）、`saleEnabled / saleConfig.listPriceWan`（一键改售价）、`rentEnabled / rentConfig.baseDailyCents`（一键改日租底价）、`title`；
  - 变更记录进 `AuditLog(action: "property.quick_update", diff: { before, after })`。

---

## 六、AI 解析管线详细设计（防幻觉 + 成本可控）

### 6.1 任务执行流水线（`rental.extract_listing_draft`）

1. **前置分流**：
   - 若 `videoKey == null`（纯朋友圈文案录房）：标记 `extractionMode = TEXT_ONLY`，直接跳至步骤 4。
2. **步骤 1：云端音频转写（ASR）**
   - 服务端为 `videoKey` 生成有效期 **15 分钟的 OSS 只读签名 URL**（不暴露永久私密地址）；
   - 调用阿里云百炼异步文件转写 API（`paraformer-v2`，支持直接拉取 `.mp4/.mov` 视频 URL 提取音轨并识别中文与常见地方口音），轮询至完成（单次最长等待 90 秒，每 2 秒轮询一次）；
   - 清洗语气词与空白，统计有效汉字/数字长度 `cleanLen`。
3. **步骤 2：无声 / 纯 BGM 自动视觉兜底（仅当 `cleanLen < 20` 时触发）**
   - 利用 OSS 原生截帧参数生成 3–4 张均匀分布的关键帧临时签名 URL（例如时长 `D` 秒时取 `15% / 40% / 65% / 85%` 处，`w_750,f_jpg,m_fast`）；
   - 调用 `qwen-vl-plus`，提示词明确要求：
     - 优先 OCR 读取画面中的花字字幕（小区名、面积、价格、楼层）；
     - 客观描述画面可见事实（装修程度、是否看海、有无家具家电、户型空间感），**严禁猜测看不见的价格与面积**；
   - 将 VLM 输出作为补充素材，标记 `extractionMode = VLM_FALLBACK`。
4. **步骤 3：确定性上下文注入 + 结构化抽取（`qwen-plus`）**
   - 查询当前 `cityId` 下的全部 `Community(id, name, aliases, district.name)`，压缩为紧凑清单注入 System Prompt；
   - 明确**信息优先级规则**：`merchantNote（中介文字说明） > ASR 口播转写 > VLM 画面描述`；
   - 强制 `response_format: { type: "json_object" }` 并约定防幻觉铁律：
     - `communityId` **只能**填写清单中存在的 ID，不确定必须输出 `null`（同时把听到的叫法写入 `communityMention`）；
     - 未明确提及的价格、面积、楼层必须输出 `null`，**禁止编造默认值**；
     - 必须把所有涉及金额/租金的原话原文摘录到 `priceQuotes[]`；
     - 同步生成 150–300 字的 `mediaAiSummary`（专注空间朝向、采光、看海视野、装修与适合人群，**绝不写入价格与档期**，直接服务后续语义检索）。
5. **步骤 4：确定性后处理与通知**
   - 后端代码按发布强校验规则确定性计算 `missingFields[]`（不依赖模型自己报缺什么）；
   - 落库 `status = READY`、`draftPayload`、`transcript`、`costMicroCny`、`extractMs`；
   - 入队一条商户通知（`NotifyLog` / 企微 Webhook / 微信模板消息），附带直达草稿核对页链接 `/rental?m=drafts&d=<draftId>`。

### 6.2 本地 `mock` 模式行为
当 `LLM_MODE === "mock"` 或未配置 `DASHSCOPE_API_KEY` 时：
- `core/llm/media-ai.ts` 不发起任何外网请求，直接基于 `merchantNote` 或文件名做规则提取（正则抽取小区别名、面积、售价万元、日租元），生成结构完全一致的 `RentalDraftPayload` 与模拟 `transcript`；
- 保证本地 `npm run dev` 与自动化单测零外部依赖全绿通过。

---

## 七、阿里云 OSS CORS 与 RAM 最小权限配置清单

为确保微信 H5 手机端直传稳定且符合最小安全权限原则，生产环境请严格按以下清单配置阿里云 OSS。

### 7.1 Bucket 基础安全规范
- **地域选择**：与 ECS / 百炼服务尽量同区或就近（如 `oss-cn-qingdao` 或 `oss-cn-hangzhou`），降低内网/跨区延迟与流量费。
- **读写权限（ACL）**：
  - 推荐方案（简单且低延迟）：Bucket 设为 **公共读（`public-read`）** + 关闭列目录（不开放 `ListObjects` 给匿名用户）+ 绑定自有 HTTPS 域名（`MEDIA_BASE_URL`）开启阿里云 CDN + 开启 Referer 防盗链（允许自有域名 + 微信内置浏览器空 Referer）。
  - 原因：房源图片和实拍视频本身就是要面向所有 C 端找房客户展示的公开营销资产，走 CDN 公共读可让微信 H5 秒开且费用最低；对象 key 使用随机 CUID/UUID 不可枚举。
- **对象路径规范**：
  - 草稿上传区：`providers/{providerId}/drafts/{yyyyMM}/{cuid}.{ext}`
  - 正式发布后**无需物理搬迁文件**（避免大视频拷贝开销），直接在 `PropertyMedia.storageKey` 引用同一 key。

### 7.2 OSS CORS 跨域规则清单（微信 H5 直传必填）

在阿里云 OSS 控制台 → 目标 Bucket → **数据安全 → 跨域设置（CORS）** 新增以下规则：

| 配置项 | 生产环境推荐值 | 说明 |
|---|---|---|
| **来源（AllowedOrigins）** | `https://<你的生产域名>`<br>（测试阶段可另加一条 `http://localhost:3000`） | **严禁填 `*`**，防止第三方站点借你的域名发起跨域请求 |
| **允许 Methods** | `POST`, `PUT`, `GET`, `HEAD` | `POST` 用于 PostObject 表单直传；`PUT` 预留后续分片直传；`GET/HEAD` 用于视频元信息读取 |
| **允许 Headers** | `*` | 兼容微信 X5/WKWebView 附加的 `Content-Type`、`x-oss-*`、`Authorization` 等头 |
| **暴露 Headers（ExposeHeaders）** | `ETag`, `x-oss-request-id` | 前端校验上传完整性与排查报错必填 |
| **缓存时间（MaxAgeSeconds）** | `3600` | 减少手机弱网环境下 OPTIONS 预检次数 |
| **返回 Vary: Origin** | **勾选开启** | 防止 CDN 缓存跨域响应头导致不同来源报错 |

### 7.3 RAM 最小权限策略（严格隔离，绝不用主账号 AK）

在阿里云 RAM 控制台创建**专用子账号**（如 `yintan-rental-media-svc`），仅勾选「OpenAPI 调用访问」，并只挂载以下**自定义最小权限策略**（将 `<BUCKET_NAME>` 替换为你的真实 Bucket 名）：

```json
{
  "Version": "1",
  "Statement": [
    {
      "Sid": "AllowMerchantDraftUploadAndRead",
      "Effect": "Allow",
      "Action": [
        "oss:PutObject",
        "oss:GetObject",
        "oss:AbortMultipartUpload",
        "oss:ListParts"
      ],
      "Resource": [
        "acs:oss:*:*:<BUCKET_NAME>/providers/*/drafts/*"
      ]
    },
    {
      "Sid": "AllowCleanupDiscardedDraftsOnly",
      "Effect": "Allow",
      "Action": [
        "oss:DeleteObject"
      ],
      "Resource": [
        "acs:oss:*:*:<BUCKET_NAME>/providers/*/drafts/*"
      ]
    }
  ]
}
```

> **安全边界说明**：
> - 该 RAM 账号**无权删除 Bucket、无权修改 ACL/CORS、无权遍历整个存储桶（无 `ListBucket`）、无权触碰其他目录**；
> - 即使服务端签发的 `PostObject` 表单被抓包，Policy 里已将单次请求锁死在唯一 `key`、15 分钟过期及 `content-length-range`（视频 ≤ 150MB / 图片 ≤ 15MB），攻击者无法用它覆盖他人文件或刷爆存储。

### 7.4 OSS 生命周期与防盗刷建议
1. **孤儿文件自动清理**：未提交发布且已废弃的草稿，可在定时清理脚本中调用 `DeleteObject` 删除 `DISCARDED` 超过 7 天的草稿视频；或在 OSS 配置仅针对未引用前缀的清理策略（注意：**已发布草稿仍引用 `drafts/` 下的 key，切勿在 OSS 控制台盲目配 `drafts/` 7 天全删生命周期规则！** 应由应用层定时任务对照 `PropertyMedia` 表确认无引用后再删）。
2. **CDN 带宽封顶告警**：在阿里云 CDN / OSS 控制台务必配置**单日下行流量封顶阈值**（如初期设 50GB/天自动告警或限速），防止单条视频被恶意脚本刷流量产生意外账单。

---

## 八、前端工作台与离线批量 CLI 规范

### 8.1 商户移动工作台（[`MerchantPanel.tsx`](../../src/scenes/rental/ui/MerchantPanel.tsx) 扩展）

在现有 `orders`（订单审批）和 `blocks`（线下锁档）两个 Tab 基础上，新增 2 个轻量 Tab：
1. **`ingest`（AI 录房）**：
   - 顶部统一录入卡片：选 1 条相册视频（前端立即校验 ≤ 150MB、≤ 5 分钟，并读取本地宽高与时长）+ 可选附带最多 9 张照片 + 1 个多行输入框（可粘贴朋友圈文案，或给视频补一句价格/面积）；
   - 上传时显示真实百分比进度条；进入 `QUEUED/EXTRACTING` 后提示“可放心切回微信，解析完会自动通知”，留页时每 3 秒轻量轮询草稿状态；
   - 下方展示「待确认草稿列表」；点开任意 `READY` 草稿弹出**极简核对卡**：
     - **顶部红框**：所有 `missingFields`（如未识别小区、缺面积）置顶，一键点选/输入；
     - **顶部黄框**：售价/日租价格 + `priceQuotes` 原话摘录，强制肉眼核对；
     - **折叠区**：视频预览、AI 生成的标题/卖点/描述、以及可展开的原始语音转写全文；
     - **底部主按钮**：`确认无误，立即上架`（触发 `POST /drafts/[id]/publish`）。
2. **`properties`（我的房源）**：
   - 极简卡片列表，每套房仅保留 3 个高频操作：**一键上下架开关**、**快捷改价弹窗**、**一键复制私域链接**。

### 8.2 离线批量导入 CLI：`scripts/rental-video-import.ts`

用于冷启动阶段帮 1–3 家熟人中介一次性初始化首批 20 套房（自动兼容「本地无 OSS 演示」与「生产 OSS + 云端 ASR」双模式）：
```bash
# 仅预览将要导入的素材（视频 / 同名封面 / 同名文案 / 同名口播稿）
npm run rental:video-import -- --provider provider-yintan-haian --dir ./tmp/broker_videos --dry-run

# 执行导入生成待核对草稿（追加 --publish 时，字段齐全的草稿会自动一键上架并刷新向量）
npm run rental:video-import -- \
  --provider provider-yintan-haian \
  --city yintan \
  --dir ./tmp/broker_videos \
  --concurrency 2 \
  --publish
```
- **同名素材自动配对**：扫描目录下 `.mp4 / .mov / .webm`（≤150MB）：
  - 同名 `.jpg / .jpeg / .png / .webp` → 自动作为视频封面 `posterKey`；
  - 同名 `.txt` → 自动作为 `merchantNote` 参与 LLM 结构化抽取；
  - 同名 `.transcript.txt`（可选，本地无 OSS 时用）→ 写入真实 `transcript`，直接打通口播脱敏检索与 `视频口播提及「…」` 理由透出。
- **双模式无缝切换**：
  - 未配置 `OSS_BUCKET` 且 `DEMO_MODE=true` 时，自动将视频与封面复制到 `public/providers/{providerId}/{videos|posters}/...`，本地直接支持 Range 点播与真实封面预览（加 `--no-copy` 可关闭复制）；
  - 配置好 `OSS_*` 后，无需改代码，同一命令自动切换为直传 OSS 并调用百炼 `paraformer-v2` ASR（无声自动走 `qwen-vl-plus` VLM）。
- 最终输出汇总表格（状态、是否上架、封面/口播状态、缺失字段、核对或私域链接）。

---

## 九、测试与验收清单（编码阶段必过）

编码完成后需在自动化测试中覆盖以下场景：
1. **权限与安全隔离**：
   - A 商户尝试签发 B 商户的上传凭证、读取/修改/发布/删除 B 商户的草稿 → 必须返回 `403` 并写入 `AuditLog`；
   - 提交非本商户前缀的 `videoKey` 创建草稿 → 必须返回 `400`；
   - 超大文件（> 150MB）或非法 MIME 类型请求签名 → 必须返回 `400`。
2. **状态机与幂等性**：
   - 重复调用 `POST /drafts/[id]/publish` → 第一次创建 `Property` + `PropertyMedia` + `RentalUnit`，第二次幂等返回同一 `propertyId` 不重复建房；
   - 缺失必填字段（如 `communityId` 为空或未开租/售）直接调用 `publish` → 必须返回 `400` 且列出 `missingFields`；
   - 废弃草稿后，残留的 `rental.extract_listing_draft` Job 不得把草稿改回 `READY`。
3. **AI 抽取与兜底（`mock` + 可选真实百炼联调）**：
   - 正常口播视频 → 命中 `ASR` / `ASR_PLUS_NOTE`，正确映射小区别名与 `priceQuotes`；
   - 纯配乐无声视频（转写 < 20 字）→ 自动切 `VLM_FALLBACK`；
   - 纯朋友圈文案（无视频）→ 命中 `TEXT_ONLY`，跳过 ASR 直接出草稿；
   - 确认上架后，`Property.hasVideo === true`，且 `PropertyMedia.aiSummary` 已写入并参与 `buildPropertySearchText`。
4. **工程基线**：`npm run typecheck`、`npm run lint`（零跨层耦合报错）、`npm run test:scene`、`npm run test:rental` 全绿。

---

## 十、已落地增量：视频口播 `transcript` 脱敏检索与命中片段透出

> 状态：已落地并迁移（2026-12-22，迁移 `20261222011000_property_media_transcript`）。

### 10.1 解决的问题
仅靠 LLM 提炼的 `PropertyMedia.aiSummary` 会丢失视频口播里的长尾细节（例如“阳台宽敞能晒被子”“配了洗碗机和烘干机”“电动晾衣架”“步行三分钟到早市”）。将经脱敏清洗后的 `transcript` 一并纳入房源检索，使客户在复合找房中可以直接按视频原话里的生活场景与设施关键词搜出对应房源。

### 10.2 技术实现要点
1. **数据模型（[`prisma/schema.prisma`](../../prisma/schema.prisma)）**
   - `PropertyMedia` 新增可选字段 `transcript String?`，仅用于后端向量生成、Bigram 词法匹配与命中片段提取。
   - **安全与隐私边界**：`toRentalMediaItems()` 不向前端卡片 JSON 下发 `transcript`，防止对话历史膨胀或暴露完整口播全文；原始未脱敏 `transcript` 仍只保留在 `RentalListingDraft` 供商家 10 秒核对确认。
2. **入库脱敏清洗（[`src/scenes/rental/domain/media.ts`](../../src/scenes/rental/domain/media.ts)）**
   - 新增纯函数 `sanitizeTranscriptForSearch()`：按分句（`，,；;。！？!?\n`）剔除包含手机号、座机、微信/联系方式、数值及中文口语价格（如 `急售24.8万`、`一天两百六`）以及本地演示占位符（`（本地演示...`）的分句，仅保留稳定的房源与生活配套描述，避免易变价格与隐私信息污染语义向量。
   - `publishListingDraft()` 上架时自动将 `sanitizeTranscriptForSearch(draft.transcript)` 写入 `VIDEO` 类型 `PropertyMedia.transcript`。
   - `importRentalBundle()`（`rentalImportMediaSchema`）与 `scripts/kb-sync.ts` 同步支持读写 `transcript`。
3. **搜索融合与推荐理由透出（[`src/scenes/rental/domain/media.ts`](../../src/scenes/rental/domain/media.ts)、[`src/scenes/rental/domain/discovery.ts`](../../src/scenes/rental/domain/discovery.ts)）**
   - `buildPropertySearchText()` 拼接 `caption + aiSummary + transcript`，同时参与 `Property.descriptionEmbedding`（0.65 余弦相似度）与中文 Bigram 词法重排（0.35）；另拆出 `buildPropertyBaseSearchText()`（不含 `transcript`）。
   - `findTranscriptMatchSnippet()`：仅当用户查询词中存在**基础描述未覆盖的二元/英文词元（长度 ≥2）**且确实命中视频口播时，提取对应短句（超 26 字自动居中截取并加 `…`），以 `视频口播提及「…」` 拼入 `matchReason`；正常搜索“海景”“两居”等已有字段词时不会产生重复噪声。
   - `rerankProperties()` 补齐 `skipEmbed: filters.skipEmbed` 透传，确保 `quick` 与 `daily_quota` / `mock` 降级路径零付费 Embedding 调用。
4. **测试覆盖**
   - [`scripts/merchant-ingest.test.ts`](../../scripts/merchant-ingest.test.ts) 用例 6 覆盖：`sanitizeTranscriptForSearch` 脱敏、`findTranscriptMatchSnippet` 去噪与精准取句、`buildPropertySearchText` 融合、草稿发布落库、`toRentalMediaItems` 不泄露，以及 `discoverProperties(..., { skipEmbed: true })` 端到端命中并透出 `视频口播提及「…」`。
