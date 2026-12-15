# 下一步优化分析：P0/P1、core 目录重组，以及旅居场景和 RAG

先更正上一轮评估的三处疏漏：

1. **分层规则其实已经由 ESLint 强制执行。** `eslint.config.mjs` 禁止 `core` 引用 `scenes`、`components`、`app`，各场景之间也互相隔离。但 `components → scenes/haircut` 和 `app/api → scenes/haircut/*` 这两个方向**没有规则约束**，耦合正是从这里漏进来的。
2. **旅居场景已有设计文档** `yintan_rental_scene_plan.md`，里面写了 `core/rag`、`RentalOrder`、GIST 防重租。下面的建议与它对齐，只补它没覆盖到的风险。
3. **core 里没有任何 `server-only` 保护。** 前端只引用了 `@/core/cards`，其余约 95% 是服务端代码。目录本身看不出哪些文件前端可以安全引用。

---

## 一、P0：上线阻塞项

| # | 问题 | 位置 | 优化做法 |
|---|---|---|---|
| P0-1 | 限流用进程内 `Map`：多实例下失效，key 也从不清理，会持续占用内存 | `rateLimit` | 改为 PG 计数表（固定窗口 + `ON CONFLICT` 累加），或接 Redis。拆到 `core/infra/rate-limit.ts` |
| P0-2 | cron 接口支持 `?key=` 传密钥，会出现在 Nginx/CDN 日志里；比较方式也不是常量时间 | `tick` | 只接受 `Authorization: Bearer`，用 `timingSafeEqual` 比较 |
| P0-3 | 内容安全只检查长度；**大模型输出完全没有审核**，而且是边生成边推流 | `moderation.ts`、`runSceneLLM` | 接入阿里云文本审核。输出侧在流式中按句缓冲审核，或在 `done` 前做整轮审核，不通过就发 `error` 并替换已落库的内容。国内生成式 AI 上线合规需要这一项 |
| P0-4 | 阿里云短信未实现 | `aliyunSend` | 实现 SendSms |
| P0-5 | 生产环境没有配置自检，`DEMO_MODE=true` 或 `SMS_MODE=mock` 也能启动 | `env.ts` | 在 `NODE_ENV=production` 时用 `superRefine` 拒绝启动 |

## 二、P1：必须在开发旅居场景之前完成（否则第二个场景会复制耦合）

| # | 问题 | 优化做法 |
|---|---|---|
| P1-1 | **前端壳层绑定理发业务**：<br>• `ChatApp.tsx` 写死了欢迎语、`pick_style`、`session.shop`<br>• `types.ts` 写死了 `onPick(StyleItem)`<br>• `MerchantPanel.tsx` 和 `Gallery.tsx` 放错了目录 | ① 卡片回调统一成 `onAction(action: unknown)`，由场景渲染器自己构造 action<br>② 新增前端 `SceneClientConfig`（欢迎语构造、快捷入口、头部信息、商家面板组件），注册到 `ui.ts`<br>③ `ChatApp` 改为接收 `sceneId` 参数<br>④ 商家面板和图库移到 `scenes/haircut/ui/` |
| P1-2 | **启动数据接口绑定理发业务**：`session/route.ts` 返回 shop、styles、booking | 拆成两部分：<br>• 通用 `/api/session` 只返回 user<br>• 在 `Scene` 契约里新增 `bootstrap(user)`，由 `/api/scenes/[scene]/bootstrap` 统一分发 |
| P1-3 | **交易类接口没有按场景划分命名空间**：`/api/bookings/*` 实际上是理发专用 | 统一约定为 `app/api/<sceneId>/*`（与租房规划的 `api/rental/*` 一致）。理发接口迁到 `api/haircut/*`，旧路径保留一个版本的转发 |
| P1-4 | **ESLint 规则缺口** | 增加两条规则：<br>• `src/components/**` 禁止引用 `@/scenes/*/`<br>• `src/app/**` 只能引用 `@/scenes/<id>` 的**公开入口**（`index.ts` 或 `api.ts`），不能直接进入 `domain/` |
| P1-5 | **CI 缺失** | 增加 GitHub Actions：`typecheck → lint → test:scene → test:ui → build`。用 `services: postgres` 镜像跑一组数据库集成测试，覆盖预约并发冲突（23P01）、幂等、Job 回收与退避 |
| P1-6 | **状态事件写在事务外**：`createBooking` 中的 `appendEventForUser` 在事务提交之后才执行，进程崩溃时对话会丢失这条状态 | 移到事务内执行（该函数已经支持传入 `tx`） |
| P1-7 | **大模型客户端每次请求都新建**，配置也写死为 DashScope | 抽出 `core/llm/`，统一提供 `chat()` 和 `embed()` 两个入口。RAG 的 embedding 也走这里，避免出现两套配置 |

## 三、core 目录重组

当前 core 是 13 个平铺文件加 2 个子目录。问题有三个：**前后端可用性看不出来**、**基础设施和平台能力混在一起**、**RAG 和 LLM 没有位置可放**。建议按"能力域"分组，并显式划出前端可用区：

```
src/core/
├─ protocol/        ★ 前端可安全引用（唯一允许 components/scenes-ui 引用的 core 子目录）
│   ├─ cards.ts         ← core/cards.ts
│   └─ format.ts        ← time.ts 中的纯格式化函数（fmtPrice、dayLabel 等）
├─ platform/        场景插件内核
│   └─ scene.ts         ← Scene 契约（新增 bootstrap?、knowledge? 声明）
├─ agent/           对话编排
│   ├─ chat.ts  runner.ts  tool.ts
│   └─ context.ts       新增：历史消息 + 摘要 + RAG 片段的 token 预算拼装
├─ llm/             新增：模型供应商抽象
│   ├─ client.ts        chat 客户端单例
│   └─ embed.ts         embedding（mock 模式返回 null）
├─ rag/             新增：通用知识库（不认识任何场景）
│   ├─ chunk.ts  ingest.ts  search.ts
│   └─ tool.ts          defineKnowledgeTool(sceneId, filters) 工厂函数，产出 kind:"read" 工具
├─ nlu/
│   └─ parse.ts         ← agent/parse.ts（中文日期/人数解析属于规则兜底，不属于 agent 编排）
├─ workflow/        state-machine.ts ← workflow.ts；jobs.ts
├─ identity/        session.ts、phone.ts、tokens.ts
├─ infra/           db.ts、env.ts、http.ts、rate-limit.ts、images.ts、time.ts（时区计算）
└─ adapters/        sms、wechat、notifier、moderation（不变）
```

配套规则：

- **除 `protocol/` 外，所有文件首行加 `import "server-only"`。** 这样一旦误把服务端模块打包进客户端，构建阶段就会直接报错。
- **ESLint 增加一条规则：** `components/**` 和 `scenes/*/ui/**` 只允许引用 `@/core/protocol/*`。
- **迁移方式：** 用 IDE 的移动文件重构，保留旧路径的 re-export 一个迭代周期。这是纯机械改动，不涉及行为变化，`typecheck`、`lint` 和现有测试都通过即可视为完成。

## 四、RAG 接入 Agent：关键设计点

在 `yintan_rental_scene_plan.md` 的基础上，补充文档没有展开的几处：

```mermaid
flowchart LR
  MD["knowledge/rental/*.md"] -->|npm run kb:sync<br/>确定性脚本，非 LLM| ING[core/rag/ingest<br/>sha256 增量 + 事务]
  ING --> T[(KnowledgeDoc / KnowledgeChunk)]
  U[用户提问] --> R[runSceneLLM]
  R -->|tool: searchRentalKnowledge kind=read| S[core/rag/search<br/>sceneId 强制过滤 + 元数据过滤]
  S --> T
  S -->|Top-K 片段 + 出处| R
  R -->|硬事实| Q[checkAvailabilityAndQuote<br/>SQL + 确定性算价]
  R --> O[回答 + 引用来源卡]
```

1. **检索作为工具，而不是每轮都预先注入。**
   - 复用现有的 `read` 安全边界，由模型自己判断是否需要检索，问价格、问档期时不会浪费 token。
   - 在 core 里只提供 `defineKnowledgeTool` 工厂函数，`sceneId` 由工厂闭包固定，**模型无法通过参数跨场景检索**。
2. **中文混合检索的坑。**
   - PG 自带的全文检索没有中文分词器，Neon 和 RDS 也不一定支持 zhparser。
   - 关键词路径建议用 `pg_trgm`，或在应用层做二元切分，再与向量相似度做 RRF 融合。
3. **向量存储的选择。**
   - 本地用的 `embedded-postgres` 不带 pgvector。
   - V1 用 `Float[]` 加应用层余弦计算即可，**几千个切片规模下完全够用**。
   - 本地开发也可以直接改用 `pgvector/pgvector:pg17` 的 Docker 镜像，一步到位。
   - 不管选哪种，都把差异封装在 `search.ts` 内部。
4. **上下文预算。**
   - 现在 `runner.ts` 固定取最近 16 条历史。RAG 片段加进来后很容易超出上下文。
   - 新增 `agent/context.ts`，按"系统提示 > 工具结果 > 摘要 > 近期历史"的优先级分配 token 预算。
   - 顺便启用 schema 里已经存在但还没用上的 `Conversation.summary` 字段。
5. **mock 和降级模式要能用。** 没有 embedding 时，`search` 自动退化为纯关键词检索，`runFallback` 也能回答"小区有没有供暖"这类问题，延续现有"大模型失败自动降级"的设计。
6. **引用溯源和防编造。**
   - 工具结果中带上 `docTitle#heading`，前端新增一个通用的来源卡片，放在 `protocol/cards` 的 `CommonCard` 里。
   - 提示词规定：没有检索到的信息一律回答"暂无资料"。
7. **评测。** 新增 `scripts/rag.test.ts`，准备 20～30 条标准问答，校验 recall@4。这是 RAG 质量唯一可量化的门禁，应该一起纳入 CI。
8. **红线。** 价格、空房日历、订单状态**绝不进入知识库**。知识库只能通过 `kb:sync` 脚本写入，大模型没有任何写入知识库的路径。

## 五、建议实施顺序

| 阶段 | 内容 | 依赖 |
|---|---|---|
| **S1**（约 2～3 天） | P0-1、P0-2、P0-5、P1-5 CI、P1-6 | 无 |
| **S2**（约 2 天） | core 目录重组 + `server-only` + ESLint 补规则（P1-4） | S1 的 CI 作为回归保障 |
| **S3**（约 3～4 天） | 前端壳层和接口场景化（P1-1、P1-2、P1-3）、`core/llm`（P1-7） | S2 |
| **S4**（约 1 周） | `core/rag` 加旅居场景，按设计文档的 Step 1～3 推进 | S3。旅居场景是检验平台化是否真正成立的验收用例 |
| 并行 | P0-3、P0-4 外部服务接入 | 等资质审批，可以与 S2～S4 并行 |

S3 必须在 S4 之前完成。否则设计文档中的 `/rental` 页面只能复制一份 `ChatApp`，平台化就会倒退成"两套代码"。

## 六、优化后评分预估

| 维度 | 当前（已修正） | 完成 S1～S3 后 | 完成 S4 后 | 说明 |
|---|:---:|:---:|:---:|---|
| 平台化与多场景 | 7.2 | 8.0 | **8.7** | 只有第二个场景**真正跑通**才算证明平台成立。剩余差距：商家/租户身份没有通用抽象（`Shop.ownerUserId` 和 `RentalHost` 各管各的）、单店铺 `getShop()`、场景配置没有后台管理 |
| 技术架构与分层 | 8.6 | 8.9 | **9.0** | 有了 `protocol` 边界、`server-only` 和更完整的 ESLint 规则，分层完全由工具保证，不再依赖自觉 |
| AI Agent 工程 | 8.8 | 8.9 | **9.2** | 加入 RAG 工具化、引用溯源、上下文预算和摘要。缺少调用链追踪和线上质量评估，所以不到 9.5 |
| 数据、并发与可靠性 | 8.3 | 8.6 | **8.7** | 状态事件写入事务内、租房 GIST 日期区间防重租。Job 仍然是串行执行 |
| 安全与合规 | 7.8 | 8.4 | **8.6** | 限流、cron、配置自检补齐。P0-3 和 P0-4 接入完成后可以再加约 0.4 分。RAG 引入了少量文档注入风险，但知识库只由店主写入，可控 |
| 工程质量与就绪度 | 7.4 | 8.5 | **8.6** | CI、数据库集成测试和 RAG 评测集都有了门禁。缺口是可观测性（结构化日志和告警） |
| **综合** | **8.0** | **8.6** | **8.8** | 外部服务接入和可观测性补齐后，可以达到约 9.0 |

当前综合分修正为 8.0，是因为 ESLint 分层规则本来就存在，上一轮低估了工程质量这一项。

**结论：**
- **最该优先做的是 S3。** 它决定旅居场景是"插件接入"还是"复制一套代码"。
- **core 重组的核心是区分前后端。** 关键是 `protocol/` 与 `server-only` 的划分，以及给 `llm/` 和 `rag/` 留好位置；目录美观是次要的。
- **RAG 的核心原则是"工具化 + 场景闭包隔离 + 硬事实不进知识库"。**

我已把"ESLint 强制分层（core 不得引用 scenes、components、app；场景之间隔离）"记录为仓库记忆，供后续开发参考。如果需要，我可以从 S1 开始直接实施。