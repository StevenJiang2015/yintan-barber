# 单体 Agent v2 架构优化设计说明（面向多商户买卖看房与按天租房）

> **基线依据**：[AGENT_ARCHITECTURE_ASSESSMENT.md](./AGENT_ARCHITECTURE_ASSESSMENT.md)（v1 理发单 Agent 核验报告，综合评分 7.0/10）、[AGENT_SCALING_BLUEPRINT.md](./AGENT_SCALING_BLUEPRINT.md)、[runner.ts](../src/core/agent/runner.ts)、[tool.ts](../src/core/agent/tool.ts) 与已对齐的业务与数据蓝图 [RENTAL_VIEWING_DESIGN.md](./RENTAL_VIEWING_DESIGN.md)。
> **设计原则**：**坚持单体 Agent 架构**，优先以结构性护栏保证业务功能 100% 正确性，再通过编译期/运行时优化打造「一问即对比、零幻觉、低延迟、低成本、可降级」的 AI 原生应用体验。

---

## 一、战略定调：为什么复杂度升级后依然首选「单体 Agent」？

引入「共享城市小区 RAG + 多商户隔离房源 + 买卖看房 + 按天租房算价 + 横向对比 + 实拍视频」后，最常见的工程诱惑是拆成多 Agent（例如：路由 Supervisor + 小区 RAG 顾问 + 找房对比 Agent + 看房预约 Agent + 租房算价 Agent）。**但在本业务场景下，优化后的单体 Agent 显著优于多 Agent：**

| 对比维度 | 多 Agent（Supervisor + Handoff） | 优化后的单体 Agent v2（本项目方案） |
|---|---|---|
| **跨意图复合提问** | 「冬天带父母过冬哪片有暖气、对比两套两居、住 60 天多少钱、下周能看吗？」会触发 3–4 次 Agent 切换，上下文反复序列化与丢失 | **1 个上下文、1 次复合发现工具调用**串联 RAG + 筛房 + 算价，天然适配「边问小区、边比房、先租后买」的真实对话流 |
| **Token 与延迟** | 每跳一次 Agent 都重复发送 System Prompt 与历史消息，实测延迟增 2–3 倍、Token 增 2.5–4 倍 | 稳定前缀吃满 **Prompt Cache** + 复合只读工具压减循环轮次，单轮模糊对比控制在 **2.5–3.5s**、**1 轮工具调用** |
| **功能正确性与安全隔离** | 靠“分工”并不自带安全隔离；若某个子 Agent 拥有写权限仍会误操作，且跨 Agent 状态下更容易产生脏状态 | 安全不靠拆 Agent，而靠 **ToolKind（`read/draft/propose`）+ 租户闭包隔离 + 输出事实核验 + Propose-Commit 双 GIST 约束** |
| **维护与评测成本（1–2 人团队）** | Prompt 散落在 4–5 个 Agent 与路由器里，改一处引发连锁漂移，排错与离线 Eval 极其困难 | 整个运行时控制在 **600–700 行可读 TypeScript**，全链路单条 `AgentTrace` 一目了然，离线 Eval 回归简单可控 |

> [!IMPORTANT]
> **清晰演进边界（何时才考虑引入子 Agent / 异步工作流）**：
> 只有当未来出现**长周期异步后台任务**（如“持续帮我蹲某小区降价或空房释放，满足条件主动联系房东核实再推给用户”）或**完全无上下文共享的跨行业开放编排**时，才引入后台异步 Agent 或编排器。对于前端实时交互式导购与预约，**单体 Agent + 确定性微工作流工具**是正确性、体验与成本的全局最优点。

---

## 二、从 v1 到 v2：单体 Agent 架构升级定位

[AGENT_ARCHITECTURE_ASSESSMENT.md](./AGENT_ARCHITECTURE_ASSESSMENT.md) 将理发 v1 归类为：**「路由门控 + 有界 ReAct + Propose–Commit」**。
面向房产看房与租房的复杂语义检索与多商户隔离需求，升级为 **单体 Agent v2**：

> **一句话定位**：**「多通道路由门控 + 缓存友好型有界 ReAct + 代码编排复合工具（Compound Micro-Workflow）+ 五层结构化记忆 + 十一道纵深验证防线（含租户闭包、RAG 溯源与输出事实核验）+ Propose–Commit 确定性执行」**。

```mermaid
flowchart TB
  IN["用户输入 text / action / 房源库勾选对比"] --> V0

  subgraph GUARD["入口与租户守卫（V0 + V1）"]
    V0["V0 入口解析：userId / sceneId / cityId / scopeMerchantId 不可篡改闭包"]
    V1["V1 Zod 信封 + PG 跨实例限流 + QuotaCounter 配额检查 + 内容安全"]
  end

  GUARD --> RT{"多通道路由 Router"}
  RT -->|"action（卡片点选 / 微调胶囊 / 选时段 / 选日期）"| DET["确定性快车道 runSceneAction（0 Token）"]
  RT -->|"text 命中高置信度快捷短语或评价拦截"| FAST["前置快路径 tryFastPath / interceptText（0 Token）"]
  RT -->|"text 超配额或 mock 模式"| FB["增强规则降级 runFallback（含关键词 RAG）"]
  RT -->|"text 自由语义 / 模糊对比"| ROUTE["双档模型路由（qwen-turbo / qwen-plus）"]

  subgraph REACT["缓存友好型有界 ReAct 循环（核心推理与编排）"]
    CTX["上下文预算拼装 context.ts（静态前缀置顶 + 尾部注入阶段提示与工作记忆）"]
    LLM["流式 LLM 推理（max_tokens + low temp + include_usage）"]
    EXEC["工具调度器：draft 顺序 / read 并发 Promise.allSettled / propose 签令牌"]
    COMP["复合微工作流工具 discoverProperties（状态流 status + RAG + SQL + 向量重排 + 算价）"]
    FINAL["终轮保护：round = MAX-1 强制 tool_choice=none 保证收尾总结"]
    CTX --> LLM --> EXEC
    EXEC --> COMP
    EXEC -->|"压缩摘要 + V2/V3/V4a 软校验回填"| LLM
    LLM --> FINAL
  end

  ROUTE --> CTX
  FINAL --> V5A["V5a 确定性输出事实核验（核对回复中价格/天数/折扣/小区名与本轮工具账本）"]
  LLM -->|"超时/异常：先发 reset 清空半截气泡"| FB

  subgraph MEM["五层记忆体系"]
    M1["L1 分层工作记忆：preferences + explore + orderDraft"]
    M2["L2 短期记忆：最近 8 条 + 异步滚动摘要 summary"]
    M3["L3 工具轨迹记忆：Message.meta.toolTrace"]
    M4["L4 事件记忆：事务内写入 role=event"]
    M5["L5 长期记忆：共享 Geo RAG + 隔离业务关系表"]
  end

  EXEC <--> M1
  CTX --- M1 & M2 & M4
  COMP --> M5

  EXEC -->|"preparePropertyOrder"| HITL["V5b 人工确认卡 + 短信验证码（AI 彻底退场）"]
  HITL --> COMMIT["V6-V8 确定性交易接口 + 双 GIST 约束 + FOR UPDATE 状态机"]
  COMMIT --> M4

  DET & FAST & V5A & FB --> SAVE["落库 slots + Message + 异步写 AgentTrace"]
  SAVE --> M1 & M2 & M3
```

---

## 三、针对 v1 短板与新场景挑战的 5 项核心架构优化

### 优化一：运行时内核升级——缓存友好、并行只读、终轮收尾与无撕裂流式降级

直接解决 [AGENT_ARCHITECTURE_ASSESSMENT.md](./AGENT_ARCHITECTURE_ASSESSMENT.md) 第九节暴露的全部 5 处运行时缺口，并解决工具增多后的 Prompt Cache 失效问题：

1. **静态前缀锁死 + 尾部动态阶段提示（兼得「专注度」与「Prompt Cache 命中率」）**
   - **关键工程权衡**：若每轮根据对话阶段动态增删 `tools` 数组，会导致阿里云百炼/OpenAI 的隐式前缀缓存（Prefix Cache）频繁失效，输入 Token 费反而上涨。
   - **最优解**：保持场景核心工具清单（9 个）顺序与定义完全静态，并将固定 SOP 规则放在 `systemPrompt` 最顶部（整体约 1,500 tokens 稳定命中缓存）；把**每轮变化的动态信息**——当前时间 `nowContext()`、分层工作记忆 `slots`、以及由代码确定的**「当前对话阶段聚焦提示」**（如 `STAGE=COMPARE：用户已有 2 套候选房源，优先针对偏好点评或引导约看房/查档期`）全部放在 `systemPrompt` **最末尾**。
   - 仅当存在**整个会话不变的硬边界**（例如某私域商户仅做租房不做买卖）时，才在会话级静态裁剪工具描述。
2. **`ToolKind` 升级为 `"read" | "draft" | "propose"`，实现安全并发**
   - 明确将写会话草稿的工具从 `"read"` 独立为 `"draft"`（依然零业务写库权限）。
   - 单轮模型返回多个 `tool_calls` 时：先按顺序执行所有 `"draft"` 工具更新 `ctx.slots`，再对所有 `"read"` 工具用 `Promise.allSettled` **并发执行**（带单工具 8s 超时保护），最后串行执行 `"propose"`。在保留线程安全的同时显著压低多工具延迟。
3. **终轮强制收尾机制（修复 v1 第 4 轮静默截断）**
   - 在循环中当 `round === MAX_TOOL_ROUNDS - 1` 时，自动将请求参数设为 `tool_choice: "none"`（或在执行完第 3 轮工具后追加一次无工具总结调用），确保模型**永远有一次机会基于完整观察结果向用户输出优雅结论**。
4. **NDJSON 流式协议 v2：新增 `status` 进度事件与 `reset` 洁净降级**
   - **`{ t: "status", d: string }`**：复合工具执行 RAG 检索、房源过滤与阶梯算价时（约 0.5–1.5s），实时向前端推送透明状态提示（如 *“正在查银滩集中供暖小区资料…”* → *“正在筛选可住两居并核算 60 天折扣价…”*），把“AI 思考黑盒等待”转化为“专业顾问查资料的信任感”。
   - **`{ t: "reset" }`**：当 LLM 已流式吐出部分文字后中途超时或报错，进入 `runFallback` 前先发 `reset` 通知前端清空本轮半截气泡，彻底根除「半句乱码 + 降级文案拼接」问题。

---

### 优化二：复合微工作流工具（Compound Tool）——打造「一问即对比」杀手级体验

这是单 Agent 架构在房产/租房场景最核心的**产品差异化与降本杠杆**。

与其让大模型在 ReAct 循环里自己分 4 步调 `searchRAG` → `searchCommunities` → `searchProperties` → `calcPrice`（慢、费钱、易中途丢约束），不如将这段**高度确定的多阶段检索算价流水线封装进单个只读复合工具 `discoverProperties`**，让大模型只负责它最擅长的事——**把模糊口语翻译成结构化意图，并基于硬事实写出有人情味的对比建议**。

```mermaid
sequenceDiagram
  autonumber
  actor U as 用户
  participant L as 单体 LLM（qwen-plus）
  participant D as discoverProperties（确定性微工作流）
  participant R as core/rag + PG SQL + pricing.ts
  participant UI as 前端卡片流

  U->>L: 冬天带70岁父母住俩月，要供暖好买菜方便、电梯两居，预算别高，对比几套
  Note over L,D: 第 1 轮（仅 1 次工具调用完成 4 步编排）
  L->>D: discoverProperties(intent=RENT, geoQuery=冬季供暖买菜医院, listingQuery=电梯两居老人, filters, stay=60天)
  D-->>UI: status: 正在检索银滩片区供暖与生活配套资料...
  D->>R: 1. 共享 RAG 混合检索（cityId 闭包强制过滤）
  R-->>D: Top-4 切片 + matchedCommunityIds + 出处标题
  D-->>UI: status: 正在筛选有电梯可住两居并核算 60 天阶梯折扣...
  D->>R: 2. SQL 硬过滤（cityId + 私域 providerId + 空档 + 电梯）+ 房源描述向量重排
  D->>R: 3. 确定性算价引擎计算 60 天逐日累加与月租折扣
  D-->>UI: card: property_comparison（3套横向对齐卡 + 精确报价 + 视频角标 + 商户标签）
  D-->>UI: card: knowledge_sources（小区配套引用出处）
  D-->>L: 压缩事实账本（<= 250 tokens：3套房核心差异 + 精确总价/日均价 + 匹配小区依据）
  Note over L,UI: 第 2 轮（零工具调用，直接输出自然语言点评）
  L-->>UI: 面向带老人过冬场景输出简明对比建议（<= 150字）+ 智能微调胶囊
```

#### 让体验显著领先传统筛选产品的 4 个细节设计：
1. **零结果自动柔性松绑（Graceful Relaxation）**：
   - 传统搜索条件一多就返回“暂无房源”，用户只能自己反复删筛选条件。
   - `discoverProperties` 当严格 SQL 命中为 0 时，代码自动按优先级尝试单维度松绑（如：放宽入住日期 ±3 天、或放宽电梯/预算 15%），在同一次调用内返回 1–2 套最接近备选房源，并明确标注 `relaxedReason`（如“目标日期已满，最近空档为 11 月 5 日起”），让 AI 主动给替代方案而不是冷冰冰拒答。
2. **对比卡驱动的「0-Token 微调胶囊 + 语义追问」双轨收敛**：
   - `property_comparison` 卡片底部提供高频硬条件微调动作（`切换看买卖房`、`改住 30 天`、`只要看海`、`仅看有视频`、`约看这套`、`查完整日历`），全部走确定性 `runSceneAction`（**0 Token、毫秒重算**）；
   - 用户也可继续发模糊追问（*“A 和 B 哪个更安静、做饭方便？”*），此时无需重跑全城检索，直接基于 `slots.explore.activePropertyIds` 调 `compareProperties` 做定点深度对比。
3. **轻量房源库「多选 2–3 套 → 一键 AI 对比」**：
   - 在类似 `/gallery` 的拦截房源库中勾选 2–3 套房点击【AI 帮我对比】，作为结构化请求直达服务端：确定性代码先并行拼好这几套房的硬参数、实时报价与所属小区 RAG 亮点，**跳过第 1 轮工具循环**，直接发起单次精简 LLM 总结（结合用户 `slots.preferences` 给出个性化取舍建议）——既直观又极省 Token！
4. **多图与实拍视频的「写入期提炼、查询期零多模态开销」协同**：
   - **在线对话模型零视频多模态依赖**：对话主/快模型（如 `qwen3.8-flash` / `qwen-plus`）保持 100% 纯文本推理，不产生任何视觉/视频 Token 成本。Phase 1–2 直接将房源视频的人工/视频号文案 `caption` 拼入纯文本 `Property.descriptionEmbedding`；Phase 3 若需进一步检索口播细节，优先通过低成本离线**音轨 ASR 转文本**生成 `aiSummary` 刷新向量，仍不要求在线模型支持视频理解；
   - **极简 Token 暴露**：给 LLM 的工具 `result` 仅含 `{ hasVideo, videoDurationSec, videoHighlight }`（约 20 tokens），不传原始媒体 URL 数组；前端对比卡仅渲染轻量 WebP 封面 + `▶ 时长` 角标，点击再按需拉起全局单实例播放器（完整媒体、性能规范与视频号素材同步方案见 [RENTAL_VIEWING_DESIGN.md 第六节](./RENTAL_VIEWING_DESIGN.md)）；
   - **无录播视频的智能转化兜底**：当用户明确提出“想看视频了解这套房”但该房暂无录播视频时，AI 自动告知并一键引导预约 **30 分钟微信视频实时带看**（复用 `VIEWING` + `VIDEO` 模式），把缺失素材转化为高意向看房线索。

---

### 优化三：五层结构化记忆与上下文预算管理（`src/core/agent/context.ts`）

针对「先问小区 → 对比房源 → 改条件 → 租转买 → 约看房」的长链路交互，将 v1 的四层记忆升级为**五层分层记忆**，并彻底解决上下文膨胀与丢偏好的矛盾：

| 记忆层 | 存储位置 | 核心结构与优化点 | 写入方 |
|---|---|---|---|
| **L1 分层工作记忆** | `Conversation.slots`（JSON） | **拆为三段而非平铺字典**：<br>① `preferences`（跨租/买持久软偏好：同行人群、供暖/电梯/海景、预算倾向、偏好片区）；<br>② `explore`（当前探索态：`mode`、`activeCommunityIds`、`activePropertyIds`[当前对比的 2–3 套]）；<br>③ `orderDraft`（当前看房/订档草稿；换房或租转买时只清 `orderDraft`，**绝不丢失 `preferences`**！） | `draft` 工具、确定性动作 |
| **L2 短期记忆 + 异步摘要** | `Message`（近 8 条）+ `Conversation.summary` | 历史窗口从 16 条收紧至 **8 条**（每条含卡片压缩摘要 `formatCardForLLM`）；当会话累计超过 12 条消息时，在响应 `after()` 中用 `qwen-turbo` **异步更新 `Conversation.summary`**（零用户等待延迟） | 对话管线 + 异步后处理 |
| **L3 工具轨迹记忆** | `Message.meta.toolTrace` | 持久化每轮调用的工具名、关键入参摘要、命中小区/房源 ID 与耗时（修复 v1 跨轮丢失工具观察上下文的短板，同时供 `AgentTrace` 排错） | `runner.ts` |
| **L4 事件记忆** | `Message(role="event")` | 订单提交、商户确认/拒绝、超时释放、入住/看房完成均**在业务事务内**写入 `Message`（修复事务外写入风险），确保 AI 视角与真实库状态强一致 | `runWorkflowTransition` |
| **L5 双轨长期记忆** | `KnowledgeDoc/Chunk` + 业务关系表 | 平台管理员治理的共享城市/小区 RAG 知识 + 商户隔离的 `Property / PropertyMedia / RentalUnit / PropertyOrder` 关系表，按需由工具检索，绝不硬塞 Prompt | `kb:sync`、确定性业务接口 |

**Token 预算分配器（`src/core/agent/context.ts`）**：
按硬性优先级截断拼装，彻底杜绝超长对话撑爆上下文或抬高账单：
`1. 静态前缀（规则 + 工具 Schema，缓存锁定）` → `2. 本轮工具结果` → `3. L1 分层工作记忆 + 阶段提示` → `4. L2 滚动摘要 summary` → `5. 最近 8 条历史（超预算从最老一条逐条裁剪）`。

---

### 优化四：十一道纵深验证防线（在 v1 V1–V8 基础上新增 V0、V4a、V5a）——先保功能 100% 正确

沿用并直接对齐 [AGENT_ARCHITECTURE_ASSESSMENT.md](./AGENT_ARCHITECTURE_ASSESSMENT.md) 原有八层编号（V1–V8），针对**多商户隔离、RAG 抗幻觉、输出数字零矛盾**新增 3 道关键防线（V0、V4a、V5a），组成十一道纵深验证防线：

| 层级 | 防护环节 | 校验内容与容错机制 | 性质 |
|---|---|---|---|
| **V0（新增）** | **租户与身份闭包守卫** | `userId`、`cityId`、`scopeMerchantId` 仅由鉴权会话与入口路由解析注入 `ctx`；**所有工具 Zod Schema 物理上不接收 `userId` 或跨租户 `providerId`**。私域态查询强制附加 `WHERE providerId = ctx.scopeMerchantId` | 硬防线（防越权/防注入） |
| **V1** | 入口与配额守卫 | Zod 信封（≤300 字）、`actionSchema`、PG 跨实例限流（`QuotaCounter`）、日 AI 配额熔断、内容安全审核 | 硬防线 |
| **V2** | 工具参数清洗与校验 | `stripNullishFields` 剥离模型空值 → Zod 强校验（日期格式、买/租枚举、人数范围）→ 错误经 `formatToolError` 回填模型自纠 | 软闭环（ReAct 自纠） |
| **V3** | 工具业务预检 | 校验房源存在、属于当前城市及私域商户、已开通对应 `saleEnabled`/`rentEnabled`、满足 `minStayDays` | 软闭环 |
| **V4a（新增）** | **RAG 依据门控** | 共享知识库检索施加最低融合分阈值 `minScore`；低于阈值返回 `{ grounded: false }` 并指令模型明确回复“暂无核实资料”，禁止脱离切片编造供暖/距离/学区等事实 | 软防线（抗知识幻觉） |
| **V4b** | 提案复核与签名 | 确定性算价 + 真实套间/带看人空闲复核 + 签发 15 分钟有效 `rental:proposal` HMAC 令牌（锁死商户、房源、套间/时段、估算价） | 硬签名 |
| **V5a（新增）** | **输出侧事实账本核验** | 每轮工具执行时自动登记一份**事实数字账本**（本轮查出的所有精确价格、折后日均价、折扣率、挂牌总价、已核实小区名）。LLM 输出完成后，确定性正则核对回复文本中的金额/折扣数字是否全部可溯源至本轮账本或 `slots`；发现矛盾则记入 `AgentTrace.factCheckMismatch` 并触发纠正提示或回退卡片摘要 | 软+硬双护栏（修复 v1 核心扣分项） |
| **V5b** | 人机确认（HITL） | 用户核对确认卡并点击确认，首次提交强制短信验证码绑定手机号（AI 至此彻底退场） | 硬防线 |
| **V6** | 提交前验签与防篡改 | 校验 `idempotencyKey` 幂等、HMAC 令牌签名与 `uid` 一致、重新校验 `property.providerId === token.providerId` 与档期/时段未过期 | 硬防线 |
| **V7** | 数据库事务与双 GIST 兜底 | 事务内分配空闲 `RentalUnit` 或 `ViewingStaff`，由 **`property_stay_no_overlap`（`daterange`）** 与 **`property_viewing_no_overlap`（`tstzrange`）** 双排他约束兜底并发 409 | 终极硬防线 |
| **V8** | 状态机行锁与审计 | `ProviderMember` 资源归属鉴权（跨商户拦截记入 `AuditLog`）→ `SELECT ... FOR UPDATE` 行锁 → 业务守卫 → 事务内写事件与 Outbox `Job` | 终极硬防线 |

> [!TIP]
> **为什么 V5a（输出事实账本核验）极其划算？**
> 相比额外调一次 LLM 做 Reflection/Critic（延迟翻倍、费用翻倍），确定性数字账本核验耗时 **< 1 毫秒、0 Token**，却能精准拦截房产交易里最致命的幻觉——「卡片写着 60 天折后 ¥4,320，AI 文本顺嘴说成 ¥3,800 或 5 折」。

---

### 优化五：四层成本治理、可观测账本与离线 Eval 门禁

复用 [AGENT_SCALING_BLUEPRINT.md](./AGENT_SCALING_BLUEPRINT.md) 的经验证方案，并针对房产/RAG 场景做精准适配：

1. **四层成本治理（把单轮平均成本压到极致）**
   - **层 1（0-Token 通道优先）**：卡片点选、对比微调胶囊、翻看多图/视频、月历选天实时算价、看房时段选择、查我的预约全部走 `runSceneAction` / `tryFastPath`，预计吸收 **65%–75%** 交互流量。
   - **层 2（前缀缓存 + 复合工具压轮次 + 压缩视图）**：静态前缀吃缓存 + `discoverProperties` 3 轮变 1 轮 + 单套房摘要 ≤ 80 tokens（视频元信息仅 ~20 tokens）+ RAG 切片 ≤ 300 字/段 + `max_tokens: 450`。
   - **层 3（双档模型路由 + 失败自动升档）**：
     - `qwen-turbo` / `qwen-flash`：短句补槽（“改到周六下午两点”“住 30 天”“两个人”）、单事实查询、后台异步滚动摘要。
     - `qwen-plus`：模糊多维选房、多房横向对比、带人群画像的咨询推荐（“老人过冬买还是先租”）。
     - **容错升档**：若快模型连续 2 次触发工具 Zod 错误，同一轮内自动无缝切主模型重试。
   - **层 4（PG `QuotaCounter` 跨实例限流与静默熔断）**：单用户每分钟防刷（429）+ 单用户/单商户每日 AI 轮次封顶（触发后**静默切至增强规则降级模式**，依然可查房、算价、下看房/租房单，不丢成交）。
2. **双表可观测与审计（`AgentTrace` + `AuditLog`）**
   - `AgentTrace`：按 `(sceneId, scopeKey, providerId)` 归账，记录 `channel`（`action/fast_path/llm/fallback`）、`model`、`promptTokens`、`cachedTokens`、`completionTokens`、`costMicroCny`、`toolRounds`、`toolCalls`、`ragTopScore`、`factCheckMismatch`、`ttftMs`、`totalMs`、`fallbackReason`。
   - `AuditLog`：重点留痕 `auth.cross_provider_denied`（跨商户越权试探）、`order.view_phone`（查看客户明文手机）、`property.update_pricing`（房源基准价与折扣变更）、`block.manual_hold`（线下占档变更）。
3. **离线评测门禁（`scripts/eval-rental.ts`，30–40 条黄金用例）**
   - 任何修改 Prompt、调整 RAG 权重或更换模型前必跑，量化监控 5 项硬指标：
     1. **RAG `Recall@4`**（共享城市/小区/配套检索命中率，目标 ≥ 90%）；
     2. **防幻觉拒答率**（询问未收录小区/未核实政策时明确答“暂无资料”，目标 100%）；
     3. **工具选择与参数准确率**（买卖/租房意图分流、复合对比、视频筛选与无视频引导、时段/日历工具调用，目标 ≥ 95%）；
     4. **输出事实零矛盾率**（文本价格/天数/折扣与确定性工具账本一致率，目标 100%）；
     5. **多商户私域隔离测试**（私域态下无论怎么套话均返回 0 条竞品房源，目标 100%）与单轮平均 Token / P95 延迟基线。

---

## 四、核心层接口演进契约（克制轻量，零重框架引入）

坚持本仓库「薄内核、强类型、可读可控」的工程美学，仅对现有 [scene.ts](../src/core/scene.ts)、[tool.ts](../src/core/agent/tool.ts) 和 [cards.ts](../src/core/cards.ts) 做极小增量演进：

```ts
// 1. src/core/agent/tool.ts —— 细化 ToolKind，物理禁写 + 支持 read 安全并发
export type ToolKind = "read" | "draft" | "propose";

export type ToolOutput<TCard = never> = {
  result: unknown;
  cards?: TCard[];
  suggestions?: string[];
  /** 可选：本轮登记到确定性事实账本中的关键数值/实体，供 V5a 输出核验使用 */
  facts?: {
    amountsCents?: number[];
    discountLabels?: string[];
    entityNames?: string[];
  };
};

// 2. src/core/cards.ts —— NDJSON 流协议 v2（新增 status 进度与 reset 洁净降级）
export type StreamEvent<TCard> =
  | { t: "status"; d: string }
  | { t: "reset" }
  | { t: "text"; d: string }
  | { t: "card"; d: TCard }
  | { t: "suggest"; d: string[] }
  | { t: "error"; d: string }
  | { t: "done"; id: string };

// 3. src/core/scene.ts —— 增量支持 scopeKey、静态/动态分段 Prompt、快路径与输出核验
export interface ScenePromptParts {
  /** 静态前缀：规则与 SOP（置顶以稳定命中 Prompt Cache） */
  staticPrefix: string;
  /** 动态尾缀：当前时间、分层工作记忆 slots、当前阶段聚焦提示 */
  dynamicTail: string;
}

export interface SceneScope {
  cityId?: string;
  providerId?: string; // 非空表示单商户私域态
  mode?: string;       // 如 "buy" | "rent"
  scopeKey: string;    // "provider:<id>" | "city:<cityId>" | "default"
}

// Scene 新增可选钩子（完全向后兼容现有 haircutScene）
// - loadContext(user, slots, scope): Promise<Ctx>
// - buildPromptParts?(ctx): ScenePromptParts
// - tryFastPath?(ctx, text, out): Promise<boolean>
// - selectModelTier?(ctx, text): "fast" | "main"
// - bootstrap?(user, scope): Promise<unknown>
```

> [!NOTE]
> 上述接口全部采用**可选扩展 + 默认回退**，[haircutScene](../src/scenes/haircut/index.ts) 无需大幅改动即可无缝继续运行，同时为 `scenes/rental` 解锁完整的单体 Agent v2 全部能力。

---

## 五、优化前后工程质量多维评分对照（对齐 `AGENT_ARCHITECTURE_ASSESSMENT.md` 十二维度）

沿用 [AGENT_ARCHITECTURE_ASSESSMENT.md](./AGENT_ARCHITECTURE_ASSESSMENT.md) 第十节同一套 0–10 评分标尺与权重，评估单体 Agent v2 落地（Phase 0–2 完成）后的提升幅度：

| # | 评估维度 | v1 现状（理发） | v2 目标（看房+租房） | 业界标杆 | 核心拉升依据 |
|---|---|---:|---:|---:|---|
| 1 | 安全与权限边界 | 9.5 | **9.8** | 9.5 | 新增 V0 租户闭包隔离 + `draft/read/propose` 三态分级 + 跨商户 `AuditLog` |
| 2 | 执行层可靠性 | 9.5 | **9.5** | 9.0 | 沿用 `FOR UPDATE` + Outbox，并新增看房/套间双 GIST 排他约束 |
| 3 | 验证与护栏纵深 | 8.5 | **9.3** | 9.0 | 从 8 层升级至 11 道防线：补齐租户闭包（V0）、RAG 阈值门控（V4a）与输出事实账本核验（V5a） |
| 4 | 架构分层与可扩展性 | 9.0 | **9.3** | 9.0 | 补齐前端 `ChatApp` 去理发化、`/api/scenes/[scene]/bootstrap` 与前端 ESLint 规则 |
| 5 | 规划与工具编排 | 7.5 | **9.0** | 9.0 | 复合微工作流工具（单轮对比）、只读并发 `Promise.allSettled`、终轮 `tool_choice:"none"`、零结果柔性松绑 |
| 6 | 记忆设计 | 7.5 | **9.0** | 8.5 | 三段分层工作记忆 + 异步滚动摘要 `summary` + `toolTrace` 持久化 + 事务内事件回写 + `scopeKey` 隔离 |
| 7 | 容错与降级 | 8.5 | **9.2** | 8.5 | 新增 `reset` 洁净降级、快模型失败自动升档、配额熔断静默降级、无 Key 关键词 RAG 兜底 |
| 8 | 成本与性能治理 | 4.5 | **8.8** | 8.5 | 复合工具压轮次 + 前缀缓存锁定 + 0-Token 快车道 + 双档模型路由 + `QuotaCounter` 封顶 + 视频查询零多模态开销 |
| 9 | 可观测性与审计 | 3.5 | **8.8** | 9.0 | 全链路 `AgentTrace`（含缓存命中率、微元成本、RAG 分数、事实核验标记）+ `AuditLog` |
| 10 | 评测与质量保障 | 4.0 | **8.5** | 8.5 | 30–40 条 `eval-rental.ts` 黄金用例门禁，覆盖 RAG 召回、防幻觉、对比准确、视频引导与越权隔离 |
| 11 | 多租户与规模化就绪 | 5.0 | **8.5** | 8.5 | 核心 `Provider/ProviderMember` + 双态私域/聚合模式 + PG 跨实例限流（后台自助留 Phase 3） |
| 12 | 工程基础 | 8.5 | **9.0** | 8.5 | 强类型契约、单向依赖、完整架构与分阶段设计文档 |
| — | **加权综合分** | **7.0** | **约 9.1** | **8.8** | 保持单体 Agent 极简内核的同时，补齐 v1 全部运营与复杂查询短板 |

```mermaid
xychart-beta
  title "单体 Agent v1 现状 vs v2 目标评分对照"
  x-axis ["安全","执行","验证","分层","规划","记忆","容错","成本","观测","评测","租户","基础"]
  y-axis "分数" 0 --> 10
  bar [9.5,9.5,8.5,9.0,7.5,7.5,8.5,4.5,3.5,4.0,5.0,8.5]
  line [9.8,9.5,9.3,9.3,9.0,9.0,9.2,8.8,8.8,8.5,8.5,9.0]
```

---

## 六、实施期核心架构不变量（开发核对清单）

以下 5 条不变量需贯穿 [RENTAL_VIEWING_DESIGN.md](./RENTAL_VIEWING_DESIGN.md) 的 Phase 0–3 全部落地阶段，作为代码评审与 CI/Eval 门禁红线：

1. **绝不引入无必要的 Multi-Agent 编排**：保持单上下文、稳定静态工具前缀、尾部动态阶段提示；
2. **复合只读工具承担确定性重活**：RAG 召回 → 硬过滤 → 向量重排 → 阶梯算价全部在代码内单轮编排并直推富媒体对比卡，不让 LLM 跑多轮充当“人肉胶水”；
3. **软硬边界零妥协**：价格、折扣、空房日历、看房时段绝不进 RAG 向量，视频语义只在写入期提炼（查询期零多模态推理），回复文字经 V5a 确定性事实账本核对；
4. **租户边界靠闭包而非靠提示词**：私域 `providerId` 与登录 `userId` 不出现在任何工具参数 Schema 中；
5. **降级与熔断永远可成交**：任何 LLM 超时、报错或配额触发，均通过 `reset` 洁净切入增强规则引擎与卡片快车道，保证一单不丢。
