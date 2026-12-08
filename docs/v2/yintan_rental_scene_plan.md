# 乳山银滩旅居租房场景（`scenes/rental`）极简设计方案

> 基于现有 [`yintan-barber`](file:///home/antigravity/yintan-barber) 底座设计，面向**自有 2 套房零成本试点**。
> **核心原则**：延续「AI 提议 + 用户确认 + 代码执行」铁律；**零改动现有理发页面**，通过独立入口 `/rental` 复用同一微信服务号与 `src/core` 内核，预计 2–3 天可跑通演示闭环。

---

## 一、定位与范围：把“重履约”拆轻

旅居租房看似重履约，但 V1.0 线上只做**转化率最高、最省房东时间**的前半段，把重环节留在线下/微信私聊：

| 做（线上 AI + RAG 问答 + 确定性闭环） | 不做（留给线下 / 微信私聊） |
|---|---|
| ✅ **24 小时银滩选房/选小区 AI 顾问（基于 RAG）**：导入银滩片区、小区点评、买菜/医院/供暖/交通与房源生活攻略，支持定制化组合查询 | ❌ 在线支付租金 / 押金 |
| ✅ **房源富媒体卡片对比**：2 套房的核心亮点、实拍图、淡旺季参考价一目了然 | ❌ 电子签章 / 线上合同 |
| ✅ **长短租确定性算价 + 真实空房日历**：按天短住 / 月租 / 季租由代码精确算价，严禁 AI 心算 | ❌ 复杂房东 PC 后台 / 财务对账 |
| ✅ **双入口确定性闭环**：① 预约看房（实地 / 微信视频带看） ② 提交入住档期意向（房东一键确认锁档） | ❌ 身份证公安实名核验 / 智能门锁对接 |
| ✅ **房东极简工作台**（`/rental?m=...`）：一键确认/拒绝 + **手动录线下占档**（防止线下租出后线上撞档） | ❌ 独立部署外部向量数据库（如 Milvus） |

---

## 二、总体架构：零侵入接入 + 核心层原生 RAG

```mermaid
flowchart TB
  subgraph WX["同一微信服务号"]
    MENU["菜单：理发预约 / · 旅居租房 /rental"]
  end

  subgraph FE["独立前端入口（不动理发页面）"]
    P1["/rental 对话页：租客模式 · 房东模式 ?m= · 评价 ?r="]
  end

  subgraph API["复用核心 API + 新增租房业务 API"]
    CHAT["复用 /api/chat & /api/chat/history（传 scene=rental）"]
    CRON["复用 /api/cron/tick（自动调度 rental.* 任务）"]
    RAPI["新增 /api/rental/*（session · orders · action · blocks）"]
  end

  subgraph SCENE["新增插件 src/scenes/rental"]
    TOOLS["工具（全只读/提议）：RAG选小区问答 · 房源对比 · 查档算价 · 生成确认卡"]
    WF["确定性工作流：状态机 + 档期锁 + 通知文案"]
  end

  subgraph CORE["src/core 通用底座（复用 + 新增 rag）"]
    AGENT["agent 对话管线 & 降级"]
    RAG["新增 core/rag：Markdown切分 · 百炼Embedding · 混合检索"]
    SM["workflow 行锁状态机"]
    JOB["jobs 异步队列"]
    INF["phone 短信绑定 · tokens · adapters 通知"]
  end

  KB["knowledge/rental/*.md（小区/生活/房源攻略）"] -->|"npm run kb:sync 确定性入库"| RAG
  DB[("同一套 PostgreSQL：Knowledge* 表 + Rental* 表 + GIST 防撞档约束")]

  MENU --> P1
  P1 <--> CHAT --> AGENT --> TOOLS
  TOOLS -->|"只读检索"| RAG --> DB
  P1 --> RAPI --> WF --> SM --> DB
  WF --> JOB --> DB
  CRON --> JOB --> INF
```

> [!TIP]
> 现有 [`/api/chat`](file:///home/antigravity/yintan-barber/src/app/api/chat/route.ts) 和 [`/api/chat/history`](file:///home/antigravity/yintan-barber/src/app/api/chat/history/route.ts) **已经原生支持 `scene` 参数**！同一用户在微信里聊完理发再聊租房，数据库按 `(userId, sceneId)` 自动隔离历史和草稿槽位。只需在 [`src/proxy.ts`](file:///home/antigravity/yintan-barber/src/proxy.ts#L12) 的 `matcher` 补充 `"/rental"` 即可覆盖微信静默授权。

---

## 三、核心业务设计（针对长短租结合 + 双入口）

### 3.1 长短租算价规则：确定性代码计算，AI 绝不心算

银滩旅居房淡旺季价差很大（如 7–8 月暑期旺季 vs 5–6/9–10 月平季 vs 冬季淡季），同时支持日租、月租、季租。设计一套**极简但够用的配置化算价表**，存在每套房的 `pricingConfig`（JSON）中：

```json
{
  "minStayDays": 3,
  "depositCents": 100000,
  "utilityNote": "短租包水电；月租及以上水电燃气按民用表自理，物业费房东承担",
  "seasons": [
    { "name": "旺季(7-8月)", "months": [7, 8], "dailyCents": 26000, "monthlyCents": 450000 },
    { "name": "平季(5-6/9-10月)", "months": [5, 6, 9, 10], "dailyCents": 15000, "monthlyCents": 220000 },
    { "name": "淡季(11-4月)", "months": [11, 12, 1, 2, 3, 4], "dailyCents": 10000, "monthlyCents": 120000 }
  ],
  "longStayDiscounts": [
    { "minDays": 90, "rate": 0.9, "label": "季租（90天起）9折" }
  ]
}
```

**确定性算价规则**（放在 `src/scenes/rental/domain/pricing.ts`）：
- **短租（`< 28 天`）**：逐日匹配所属季节的 `dailyCents` 累加（自然支持跨淡旺季计算）；
- **月租/季租（`≥ 28 天`）**：按整月（30 天）套用对应季节 `monthlyCents`，不足整月的余数按该月 `monthlyCents / 30` 折算，满 90 天自动叠加季租折扣；
- 输出清晰明细：`估算总租金 + 押金说明 + 水电说明 + 是否享受长租优惠`，并标注 **“最终费用以房东确认为准”**，避免价格纠纷。

---

### 3.2 双入口订单模型与状态机（看房单 vs 入住意向单）

**关键设计区分**：看房和入住在档期占用上本质不同，但可以共享一张 `RentalOrder` 表，通过 `kind: "VIEWING" | "STAY"` 区分：

| 维度 | `VIEWING`（预约看房：实地 / 视频） | `STAY`（入住档期意向） |
|---|---|---|
| **占用什么** | 占用房东约 30 分钟看房时间（**不锁整天房源**） | 锁定该房源 `[checkIn, checkOut)` 整段日历档期 |
| **需要收集的槽位** | 哪套房 + 看房方式（实地/微信视频）+ 日期时间 + 人数 | 哪套房 + 入住日 + 退房日 + 入住人数（+ 是否带老人/小孩/宠物备注） |
| **防冲突约束** | 仅校验与该房源已有入住档期是否允许看房（已住满时可提示改视频或等空房） | **数据库 GIST 排他约束强兜底**，绝不可能把同一套房同一天租给两个人 |
| **超时未确认** | 房东 **2 小时** 未确认自动过期（可配置） | 房东 **12 小时** 未确认自动过期释放临时占档（给租客/房东沟通留缓冲） |
| **确认后动作** | 到点前 2 小时提醒房东与租客；完成后可一键转“提交入住意向” | **锁住日历**；入住前 1 天提醒交接；退房后自动邀请评价（并可顺手推荐银滩保洁/理发服务） |

```mermaid
stateDiagram-v2
  [*] --> PENDING: 租客点确认提交（绑定手机号）
  PENDING --> CONFIRMED: 房东一键确认（STAY 持续锁档）
  PENDING --> REJECTED: 房东婉拒（释放档期）
  PENDING --> EXPIRED: 超时未确认自动取消（释放档期）
  PENDING --> CANCELLED: 租客主动取消（释放档期）

  CONFIRMED --> CHECKED_IN: 房东标记已签约入住（仅 STAY）
  CONFIRMED --> COMPLETED: 看房完成（VIEWING）
  CONFIRMED --> CANCELLED: 租客取消 或 房东解约释档

  CHECKED_IN --> COMPLETED: 房东标记已退房 / 退房次日自动完成
  COMPLETED --> [*]: 对话触发轻量评价
```

> [!IMPORTANT]
> **必须给房东一个“手动占档 / 释放”功能（`RentalBlock` 表）**！
> 实际运营中，你很可能在小红书、熟人微信群或线下直接把房子租出去一个月。如果不把这段线下档期录入系统，线上 AI 还会把已租出去的房子推给新租客。
> 解决方法极简：在房东模式 `/rental?m=calendar` 提供一个卡片——选房源 → 选起止日期 → 填备注（如“微信熟人已租”或“自住”）→ 点【锁住档期】，直接写入 `RentalBlock` 表，与 `STAY` 订单一起参与空房校验。

---

### 3.3 选房与选小区 RAG 架构：软知识走 RAG，硬事实走关系表，写操作走确定性工作流

乳山银滩沿 20 公里海岸线分布着东/中/西区上百个小区，用户初次旅居时一定会提出高度定制化的问题（如“冬天带父母过冬哪片区有集中供暖、买菜去医院方便、不太潮湿？你们这两套房跟大庆小区比优势在哪？”）。只靠房源几个静态字段远远不够，引入**轻量原生 RAG 知识库**非常必要。

#### 1. 三层数据分工红线（最核心原则）

| 数据类型 | 典型内容 | 存储与检索方式 | 关键边界 |
|---|---|---|---|
| **软知识（选小区 / 旅居攻略 / 房源体验故事）** | 银滩东/中/西区对比、重点小区供暖/物业/潮湿度点评、早市/医院/高铁公交指南、2 套房的生活细节与入住贴士 | **RAG 知识库**（PostgreSQL `KnowledgeDoc` + `KnowledgeChunk`），工具 `searchRentalKnowledge` 只读检索 | 仅用于**定制化问答与推荐依据**，命中切片附带出处标题喂给模型，严禁编造未检索到的信息 |
| **硬事实（实时变动、参与交易）** | 房源实时空房日历、淡旺季精确租金与折扣、押金、面积、订单状态 | **关系业务表**（`RentalProperty` / `RentalOrder` / `RentalBlock`），确定性 SQL 工具查询 | 价格与空房档期**绝不进 RAG 碎片**，永远由确定性代码现算 |
| **状态写入（看房、锁档、审单、知识入库）** | 提交看房/入住、房东审批、手动占档、导入/更新知识库文档 | **确定性工作流**（`rental:proposal` 令牌 + `runWorkflowTransition` + `kb:sync` 事务入库） | 聊天大模型**零写库权限**，既不能下单，也不能改知识库 |

#### 2. 为什么选“PostgreSQL 原生混合 RAG”，不引入外部向量库？

- **零额外基础设施**：直接存在现有的同一套 PostgreSQL 里，**不加 Milvus / Pinecone / Qdrant**，本地、Vercel+Neon、阿里云 RDS 三阶段迁移依然是一份库。
- **复用同一个百炼 API Key**：直接用已有的 `openai` SDK 调用百炼 OpenAI 兼容接口的 `text-embedding-v3`（512 维或 1024 维，中文语义效果好且成本极低）。
- **避开本地 `embedded-postgres` 的 `pgvector` 兼容陷阱**：
  - 仓库本地开发用 [`scripts/db-local.mjs`](file:///home/antigravity/yintan-barber/scripts/db-local.mjs)（`embedded-postgres`），它**默认不含 `pgvector` C 扩展**，而 Neon 和阿里云 RDS 都支持 `pgvector`。
  - **推荐的 V1 务实方案（全环境零兼容坑）**：`KnowledgeChunk` 用 PostgreSQL 标准 `Float[]`（`double precision[]`）存向量 + 元数据列（`sceneId`、`category`、`community`、`propertyId`、`tags`），检索时走 **Hybrid 混合检索** = `元数据过滤` + `余弦语义相似度 (0.7)` + `关键词精确命中加权 (0.3)`。
  - **性能实测级别**：起步 50–300 条切片（即使扩到 100 个小区约 3,000 条切片），按 `sceneId` 过滤后在 Node 内存算余弦相似度只需 **< 2 毫秒**，而且对“大庆二区”“潮汐湖”“人民医院”这类专有名词的**混合检索精度高于纯向量检索**！
  - **平滑升级路径**：未来若扩展到上万条全威海文旅文档，只需给同一张表加一列 `vector(1024)` + `pgvector` HNSW 索引，替换 `src/core/rag/search.ts` 内部 10 行 SQL，**上层 Tool、Prompt、导入脚本一行不动**。（如果你本地开发习惯用 Docker `pgvector/pgvector:pg17`，也可以直接一步上 `pgvector`。）
- **本地无 Key 降级**：与 `LLM_MODE=mock` 一致，没有配置 `DASHSCOPE_API_KEY` 时，RAG 自动降级为**关键词 + 标签 + 元数据检索**，本地开发与冒烟测试全程离线可跑。

#### 3. 极简知识库导入流（启动前一键导入，后续随时增补）

```mermaid
flowchart LR
  MD["knowledge/rental/*.md（带简单元数据头）"] --> CLI["npm run kb:sync（确定性导入脚本）"]
  CLI --> HASH["计算 sha256，仅对新增/变更文档切片（省费幂等）"]
  HASH --> EMB["调用百炼 text-embedding-v3 生成向量"]
  EMB --> TX["单事务原子更新 KnowledgeDoc + KnowledgeChunk"]
```

首批只需准备 **4–6 篇精炼 Markdown** 即可启动（每篇 500–1,500 字）：
- `knowledge/rental/yintan-areas.md`：银滩东/中/西区定位、海滩距离、潮湿度与淡旺季气候；
- `knowledge/rental/living-guide.md`：买菜早市、医院、公交高铁、集中供暖与水电民用标准；
- `knowledge/rental/communities.md`：重点热门小区（含你 2 套房所在小区及周边常被拿来对比的小区）真实优缺点；
- `knowledge/rental/properties/apt-1.md` & `apt-2.md`：你自有 2 套房的居住体验细节、适合人群（老人/亲子/办公）、看房与入住须知。

#### 4. 租房场景 7 个工具（含 RAG 只读检索）

| 工具名（`src/scenes/rental/tools.ts`） | 类型 | 作用 | 产出卡片 |
|---|---|---|---|
| `searchRentalKnowledge` | `read` | **RAG 混合检索**：按用户问题 + 可选过滤（片区/小区/分类）召回最相关的 Top-4 银滩小区与生活攻略切片，供大模型做定制化分析回答 | —（纯依据喂给模型） |
| `listProperties` | `read` | 列出 2 套房的核心卡片（户型、面积、海景/楼层、参考日租/月租、当前是否可约） | `rental_properties`（房源对比卡） |
| `getPropertyDetail` | `read` | 读取某套房的完整结构化档案与实拍图 | `rental_detail`（房源图文详情卡） |
| `checkAvailabilityAndQuote` | `read` | 根据房源 + 入住/退房日期 + 人数，查真实空房日历并调用确定性算价引擎给出精确报价（冲突时给出最近可住空档） | `rental_calendar`（空房日历与报价卡） |
| `updateRentalDraft` | `read`（写槽位） | 记录用户聊出来的意图：看房还是入住、哪套房、日期、人数、看房方式（实地/视频）、备注 | — |
| `prepareRentalOrder` | `propose` | 槽位齐全后校验档期并签发 **15 分钟有效 `rental:proposal` 令牌**（锁死房源、日期、估算价） | `rental_confirm`（意向/看房确认卡 + 手机号绑定） |
| `getMyRentalOrders` | `read` | 查询用户的看房/入住申请状态、支持取消或直接拨打房东电话 | `rental_order_status`（电子凭证卡） |

加上核心自带的 `suggestReplies`，一共 8 个工具（**7 个 `read` + 1 个 `propose`，零写库工具**）。

> [!TIP]
> **单轮对话的“RAG + 硬事实”协同示例**：
> 租客问：“冬天带 70 岁父母来银滩过冬，哪片区暖气好、买菜看病方便？你们这两套房哪套更合适，11 月 1 号到 1 月 31 号住三个月大概多少钱？”
> AI 在 1 轮内自动协同调用：
> 1. `searchRentalKnowledge("冬季 集中供暖 买菜 医院 小区对比")` → 精准召回银滩供暖与生活配套切片；
> 2. `listProperties()` + `checkAvailabilityAndQuote(...)` → 从关系表拉取 2 套房的真实空档与 90 天季租 9 折精确报价；
> 3. 给租客输出有理有据的选区+选房建议，同时在下方直接弹出精确算好价的空房日历卡和 `[约微信视频看房]` `[提交入住意向]` 快捷按钮。
> 当租客点击确认后，所有落库全部走确定性接口 `POST /api/rental/orders`。

---

## 四、页面交互与卡片设计（仍坚守极简 1 主页）

沿用暖白画布 + 深青主色，租客打开 `https://你的域名/rental`：

```mermaid
flowchart TD
  OPEN["打开 /rental：欢迎语 + 2套房横向对比卡 + 快捷胶囊（看两套房 / 查空房算价 / 银滩生活配套）"] --> Q{"租客怎么交互"}
  Q -->|"自由提问：离海多远/能做饭吗/带老人住哪套"| AI["AI 调 getPropertyDetail 精准答疑 + 推合适房源"]
  Q -->|"点某套房卡片"| DET["弹出 rental_detail 详情卡（多图左右滑+放大、设施标签、价目表）"]
  AI --> ACT{"下一步选择"}
  DET --> ACT
  ACT -->|"点【预约看房】"| VIEW["选 实地看房 / 微信视频带看 + 选日期时段"]
  ACT -->|"点【查空房/订档期】"| STAY["rental_calendar 月历选入住&退房日 + 自动算价"]
  VIEW --> CFM["rental_confirm 确认卡（首次提交验证手机号）"]
  STAY --> CFM
  CFM --> HOST["通知房东（微信模板消息 + 短信/企微），打开 /rental?m=id&t=sig 一键确认"]
  HOST -->|"房东确认"| DONE["租客对话页自动弹出绿色确认凭证 + 房东微信/电话快捷入口"]
```

### 租房专属的 6 种卡片（`src/scenes/rental/cards.ts`）

1. `rental_properties`：2 套房并排/横向对比卡（封面图、标题、标签如“电梯两居·步行海边5分钟”、日租/月租起价、一键点【看详情】【查档期】）。
2. `rental_detail`：单套房图文详情卡（支持图片点击放大全屏滑动查看——2 套房甚至不用单独跳 `/gallery`，体验更顺滑！同时展示设施清单、水电政策、周边配套）。
3. `rental_calendar`：空房月历 + 算价卡（灰色不可选=已租/线下锁档，点击起止日期实时展示“共 X 天 · 估算 ¥XXXX”及一键【提交入住意向】或【先约看房】）。
4. `rental_confirm`：确认卡（明确区分“看房预约”或“入住档期意向”，展示房源、日期、人数、参考费用、线下签约说明 + 手机号验证码绑定）。
5. `rental_order_status`：电子申请凭证卡（状态色条、单号、明细、一键拨打房东、取消申请；若为看房已完成，提供一键【满意，约这套房档期】按钮）。
6. `rental_review`：退房后轻量评价卡（打星 + 一句话感受，沿用 `interceptText` 机制）。

---

## 五、数据模型设计（追加到 `prisma/schema.prisma`）

分为两小块：**2 张通用核心 RAG 表**（未来理发/保洁/维修也能复用）+ **6 张租房场景表**（严格绑定 `hostId` 与 `propertyId`，天然支持多房东）：

```mermaid
erDiagram
  KnowledgeDoc ||--o{ KnowledgeChunk : "切分为多个向量切片"
  User ||--o{ RentalOrder : "提交看房/入住"
  RentalHost ||--o{ RentalProperty : "拥有（一期1位房东2套房）"
  RentalProperty ||--o{ RentalOrder : "承接申请"
  RentalProperty ||--o{ RentalBlock : "房东手动锁档"
  RentalOrder ||--o{ RentalOrderEvent : "状态流水"
  RentalOrder ||--o| RentalReview : "退房评价"
```

### 5.1 核心通用 RAG 表（`src/core/rag` 使用，全场景复用）

| 表名 | 关键字段 | 说明 |
|---|---|---|
| `KnowledgeDoc` | `id`, `sceneId`, `slug` (`@@unique([sceneId, slug])`), `title`, `category` (`area`/`community`/`living`/`property`), `tags` (`String[]`), `metadata` (JSON，如 `community`/`propertyId`), `contentHash`, `updatedAt` | 知识文档元信息与 `sha256` 哈希（增量同步用） |
| `KnowledgeChunk` | `id`, `docId`, `sceneId`, `chunkIndex`, `heading`, `content`, `tags` (`String[]`), `metadata` (JSON), `embedding` (`Float[]`, V1 全 PG 兼容；未来可加 `vector` 列) | 切片正文与向量；按 `(sceneId, category)` 建索引 |

### 5.2 租房场景业务表（`src/scenes/rental` 使用）

| 表名 | 关键字段 | 说明 |
|---|---|---|
| `RentalHost` | `id`, `name`, `phone`, `wechatId`, `ownerUserId`, `ownerOpenid`, `wecomWebhook`, `viewingTimeoutMin`, `stayTimeoutMin` | 房东主体（一期是你本人，后续周边房东挂房直接加记录，**天然支持多房东**） |
| `RentalProperty` | `id`, `hostId`, `title`, `subtitle`, `community`, `layout`, `areaSqm`, `maxGuests`, `images` (JSON), `highlights` (JSON), `amenities` (JSON), `pricingConfig` (JSON), `active` | 房源硬事实与定价配置（确定性算价与对比卡的数据源） |
| `RentalBlock` | `id`, `propertyId`, `startDate` (`@db.Date`), `endDate` (`@db.Date`), `reason`, `createdAt` | 房东手动录制的线下已租/自住占档（左闭右开 `[startDate, endDate)`） |
| `RentalOrder` | `id`, `orderNo`, `kind` (`VIEWING`/`STAY`), `status`, `userId`, `hostId`, `propertyId`, `checkIn` (`@db.Date`?), `checkOut` (`@db.Date`?), `viewingAt` (`Timestamptz`?), `viewingMode` (`IN_PERSON`/`VIDEO`?), `guests`, `estPriceCents`, `priceBreakdown` (JSON), `remark`, `idempotencyKey` (`@unique`) | 统一承载看房单与入住意向单 |
| `RentalOrderEvent` | `id`, `orderId`, `fromStatus`, `toStatus`, `actor`, `note`, `createdAt` | 全流程审计流水 |
| `RentalReview` | `id`, `orderId` (`@unique`), `userId`, `rating`, `comment`, `createdAt` | 退房评价 |

### 数据库层防重租兜底约束（写在迁移 SQL 中）

```sql
-- 同一套房的入住意向单（PENDING / CONFIRMED / CHECKED_IN），入住日期区间 [checkIn, checkOut) 绝不允许重叠
ALTER TABLE "RentalOrder" ADD CONSTRAINT "rental_stay_no_overlap"
  EXCLUDE USING gist ("propertyId" WITH =, daterange("checkIn", "checkOut", '[)') WITH &&)
  WHERE ("kind" = 'STAY' AND "status" IN ('PENDING', 'CONFIRMED', 'CHECKED_IN'));
```

> [!NOTE]
> 使用 PostgreSQL 原生 `daterange("checkIn", "checkOut", '[)')`（左闭右开）有一个天然好处：**上一位租客 8 月 10 日退房，下一位租客 8 月 10 日入住，不算重叠**，完全符合酒店与租房的真实交接逻辑！

---

## 六、异步任务与令牌安全设计

1. **任务命名空间（自动注册到 `src/scenes/index.ts`）**：
   - `rental.notify`：即时通知（新看房/新入住申请、房东确认/婉拒、取消通知）；
   - `rental.host_reminder`：提交后 30 分钟（看房）/ 2 小时（入住）仍未处理，催办房东；
   - `rental.expire_order`：超时未确认自动改为 `EXPIRED` 并释放临时档期；
   - `rental.remind_viewing`：看房前 2 小时双向提醒；
   - `rental.remind_checkin`：入住前 1 天提醒双方确认交接时间；
   - `rental.auto_complete`：退房次日中午自动流转为 `COMPLETED` 并下发评价卡。
2. **令牌用途严格加场景前缀**（彻底避免与理发场景混用）：
   - `rental:proposal`（15 分钟，绑定 `uid`、`hostId`、`propertyId`、`kind`、日期、估算价）；
   - `rental:host`（7 天，房东单笔审批链接 `/?m=<orderId>&t=<sig>`）；
   - `rental:bind`（7 天，首次绑定房东微信身份 `/?mb=<sig>`）。

---

## 七、目录规划与分步实施计划

### 新增文件清单（严守 ESLint 分层，零修改现有 `src/scenes/haircut`）

```
knowledge/
└── rental/                      # 选房与选小区 Markdown 知识源文件（随改随导入）
    ├── yintan-areas.md          # 银滩东/中/西区对比与季节气候
    ├── living-guide.md          # 买菜早市、医院、公交高铁、供暖水电
    ├── communities.md           # 重点小区真实优缺点对比
    └── properties/              # 自有 2 套房的深度居住攻略与入住须知
scripts/
└── kb-sync.ts                   # npm run kb:sync（Markdown 切片 + 百炼 Embedding + 事务入库）
src/
├── core/
│   └── rag/                     # 新增通用 RAG 底座（不认识任何具体业务场景）
│       ├── embed.ts             # 百炼 text-embedding-v3 封装（mock 模式返回空向量）
│       ├── chunk.ts             # Markdown 按标题/长度切片
│       ├── ingest.ts            # sha256 增量校验 + 事务原子落库
│       └── search.ts            # Hybrid 混合检索（元数据过滤 + 余弦语义 + 关键词打分）
├── scenes/
│   ├── index.ts                 # 仅加 1 行：entry(rentalScene)
│   ├── cards.ts                 # 仅加 1 行：并入 RentalCard
│   ├── ui.ts                    # 仅加 1 行：merge(..., rentalCardRenderers)
│   └── rental/                  # 全新独立插件目录
│       ├── index.ts             # defineScene 组装
│       ├── cards.ts             # 6 种卡片 + rentalActionSchema + RentalSlots
│       ├── prompt.ts            # 银滩租房顾问系统提示词（严禁脱离检索结果编造小区信息）
│       ├── tools.ts             # 8 个工具（含 searchRentalKnowledge 只读 RAG + 1 个 propose）
│       ├── fallback.ts          # 确定性按钮通道 + 无 LLM 规则兜底
│       ├── workflow.ts          # 状态机规则 + 通知文案
│       ├── domain/
│       │   ├── pricing.ts       # 长短租淡旺季确定性算价引擎
│       │   ├── availability.ts  # 空房月历计算（合并 RentalOrder + RentalBlock）
│       │   ├── order.ts         # proposeRentalOrder / createRentalOrder / transition
│       │   ├── host.ts          # 房东鉴权（严格按订单/房源所属 hostId 判权）
│       │   ├── tokens.ts        # rental:* 令牌签发校验
│       │   └── handlers.ts      # rental.* 异步任务处理器
│       └── ui/                  # 租房专属卡片组件 + 房东审批/锁档面板
├── app/
│   ├── rental/page.tsx          # 独立租房对话主页（含 ?m= 房东模式 / ?m=calendar 锁档）
│   └── api/rental/
│       ├── session/route.ts     # 返回 2 套房精选 + 当前用户进行中的看房/入住申请
│       ├── orders/route.ts      # POST 提交看房/入住意向（校验令牌 + 绑手机 + 锁档）
│       ├── orders/[id]/action/route.ts  # 房东确认/拒绝/入住/完成、租客取消
│       ├── orders/[id]/review/route.ts  # 退房评价
│       └── blocks/route.ts      # 房东手动锁档 / 释放线下档期
└── proxy.ts                     # matcher 增加 "/rental"
```

### 3 步快速落地节奏

| 阶段 | 交付内容 | 验收标准 |
|---|---|---|
| **Step 1：数据、RAG 底座与核心域** | `schema.prisma` 新增 2 张 RAG 表 + 6 张租房表 + GIST 防重租迁移；实现 `src/core/rag/*` + `npm run kb:sync`；实现 `pricing.ts` / `availability.ts` / `order.ts` / `workflow.ts` 并导入初始银滩知识库 | 单测验证：① Markdown 切片与 Hybrid 混合检索命中率；② 长短租跨季算价；③ 并发抢同档期 409 拦截与 `RentalBlock` 生效 |
| **Step 2：Agent 插件与注册** | `scenes/rental/{cards,prompt,tools,fallback,index}.ts`（含 `searchRentalKnowledge` 只读 RAG 工具）+ 注册到 `scenes/index.ts` | `npm run lint`（验证分层隔离）+ `npm run test:scene` 通过；mock 与百炼双模式均可定制问答小区 + 查房算价 + 出确认卡 |
| **Step 3：前端 `/rental` 与房东工作台** | 6 种卡片组件 + `/rental` 页面 + 房东审批与手动锁档面板 + 端到端冒烟脚本 | 完整跑通「定制问小区/供暖/买菜 → 看 2 套房对比 → 查空房算价 → 约看房/提交入住意向 → 房东一键确认 → 手动锁档」全闭环 |

---

## 八、开工前只需你提供的基础素材（先占位开干也可以）

如果这个“**PostgreSQL 原生混合 RAG + 确定性交易工作流**”方案确认可行，我们可以立即按 Step 1 → Step 3 动手落地。你可以发我以下素材（暂时不全的话，我先用贴近乳山银滩实际的示例数据跑通，之后你随时修改 `knowledge/rental/*.md` 跑一遍 `npm run kb:sync` 即可更新）：

1. **2 套自有房的基础信息**：所在银滩小区名、户型/面积、楼层/电梯、距海距离、淡旺季参考日租与月租价、起租天数；
2. **首批想放进 RAG 知识库的银滩资料**：比如你熟悉的几个重点小区优缺点、周边菜市场/医院/公交或供暖情况（哪怕是口语化的零散笔记，我可以直接帮你整理成标准 Markdown 知识库文件）。

