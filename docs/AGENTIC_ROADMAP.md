当前**单业务场景 Agentic MVP（理发预约）**进行技术架构与设计实现评价，可复用的最佳实践，**后续快速扩展新业务场景（保洁、维修、租房、旅居等）的技术架构演进方案与详细 Roadmap**。

---

## 一、当前单场景 MVP 技术架构与设计实现评价

### 1.1 整体架构设计亮点（为什么这套单场景 MVP 质量高）

当前代码（手写业务与底座代码约 5.1k 行）没有停留在“能跑的 Demo 脚本”层面，而是已经在单场景内完成了**平台级分层与确定性闭环**：

1. **严格的插件化分层与编译/静态检查保护**
   - 目录划分为三层：通用平台内核 `src/core/`、业务场景插件 `src/scenes/haircut/`、路由与通用外壳 `src/app/` + `src/components/`。
   - `eslint.config.mjs` 通过 `no-restricted-imports` 硬性禁止 `src/core/` 反向引用场景或 UI，并自动扫描 `src/scenes/` 下的子目录禁止跨场景直接 import，从机制上杜绝了架构腐化。
2. **结构化的 AI 安全边界（零写库幻觉）**
   - 在 `tool.ts` 中，`ToolKind` 在类型与运行时双重限制仅允许 `"read" | "propose"`，不存在 `"write"` 工具。
   - AI 最多只能调用 `proposeBooking` 生成带 10 分钟有效期、HMAC 签名的提案令牌（`proposal_token`）及确认卡片；真正的落库必须由用户点击卡片触发确定性接口 `route.ts` → `createBooking`，服务端只信签名令牌，不信前端传参。
3. **“双通道 + 降级兜底”的对话运行时**
   - 在 `chat.ts` 的 `handleChatTurn` 与 `runner.ts` 中，卡片/按钮交互直接走 `runSceneAction`（零 Token 消耗、毫秒级响应、100% 确定性）；自由文本才走 `runSceneText` → `runSceneLLM`。
   - 当无 API Key、网络抖动或模型超时时，自动无缝回退到场景的 `runFallback` 规则引擎，保证核心预约链路离线也能跑通（`smoke.mjs` 26 项端到端验证即受益于此）。
4. **单一事实源（Single Source of Truth）**
   - `defineTool` 利用 Zod v4 的 `z.toJSONSchema` 自动导出 OpenAI Function Calling 参数定义，同时承担入参 `null` 清洗与服务端校验。
   - 前端卡片注册表 `sceneCardRenderers` 采用类型映射校验，新增卡片类型漏写 UI 组件会在编译期直接报错。
5. **数据库兜底的数据一致性与跨平台任务队列**
   - PostgreSQL `EXCLUDE USING gist` 排他约束在数据库内核层防止同一理发师时段重叠超卖；`runWorkflowTransition` 统一封装 `SELECT ... FOR UPDATE` 行锁、角色鉴权、状态守卫与事件落库。
   - `jobs.ts` 中的 `processDueJobs` 基于 `FOR UPDATE SKIP LOCKED` + 5 分钟崩溃回收 + 指数退避重试，配合 Next.js `after()` 与 `/api/cron/tick`，让同一套代码零改动兼容 **Vercel Hobby Serverless** 与 **阿里云 ECS Docker**。

### 1.2 各维度工程评估与当前短板

| 评价维度 | 当前成熟度 | 核心优势 | 迈向多场景/生产级的主要短板 |
|---|---|---|---|
| **Agent 安全与确定性** | ★★★★★ | `read/propose` 边界、HMAC 提案令牌、幂等键、状态回写对话流 | `updateBookingDraft` 修改会话草稿却标为 `read`，多场景下建议拆出显式的 `draft` 类别 |
| **场景插件化内核** | ★★★★½ | `Scene` 契约精炼，对话按 `(userId, sceneId)` 隔离，任务按 `<sceneId>.<name>` 命名 | 页面外壳（如 `route.ts`、欢迎头、商家面板）和预约路由 `route.ts` 仍直接绑定 `haircut` |
| **数据一致性与存储** | ★★★★½ | `timestamptz` + 数据库级强制 `UTC`、GiST 防超卖、行锁状态机 | `Job`、`Message`、`NotifyLog`、`SmsCode` 缺少定期归档/清理任务 |
| **多商家/多供给方支持** | ★★½ | 表结构已含 `shopId`（见 `seed.ts` 与 `schema.prisma`） | 代码中多处 `getShop()` 硬取首店；商家鉴权未按预约所属 `shopId` 校验；缺少跨场景通用的“服务供给方（Provider）”抽象 |
| **生产运维与可观测性** | ★★½ | `/api/health` 含 DB 连通性与时区防呆检查，通知落 `NotifyLog` | 进程内内存 `rateLimit` 在多实例/Serverless 下失效；缺少 `AgentTrace`（Token/耗时/工具轨迹）与线上真实适配器（阿里云短信、内容安全、微信安全模式 AES） |

---

## 二、Agentic 原生应用开发最佳实践与建议

在后续团队或个人扩写新业务场景时，建议将以下 **8 条工程铁律** 作为 Code Review 的硬性标准（已在 `AGENTIC_PLAYBOOK.md` 的基础上结合最新架构提炼）：

1. **能力边界由工具类型决定，绝不靠 Prompt 约束安全**
   - 严禁给 LLM 提供直接写业务主表、发短信、改订单状态的工具。凡涉及资金、履约、预约锁定的动作，一律走 **`propose` 工具产出签名令牌 → 前端渲染确认卡片 → 用户点击 → 确定性 REST API 校验令牌并落库**。
2. **高频路径走确定性 Action，长尾表达走 LLM**
   - 像“选发型 → 选日期/时段/人数（`SlotPickerCard`）→ 点选快捷回复”这类结构化高频动作，必须通过 `actionSchema` 走 `runSceneAction`，跳过大模型。这样 70%+ 的交互零延迟、零模型成本。
3. **双向状态同步：把卡片与异步事件压缩回 LLM 上下文**
   - 前端展示的富媒体卡片，必须实现 `Scene` 的 `formatCardForLLM` 生成简短文本摘要；后台异步状态流转（如商家确认、超时取消、服务完成）必须通过 `appendEventForUser` 写回对话流，否则下一轮用户追问“我的单子怎么样了”时 AI 会失忆。
4. **无状态每轮重装 System Prompt，草稿槽位显式化**
   - 不依赖模型“记住”几十轮前的细节，每轮对话由 `systemPrompt(ctx)` 动态注入当前北京时间（`Asia/Shanghai`）、门店/服务商摘要与 `conv.slots` 草稿进度。
5. **所有新增场景必须自带确定性 Fallback 与离线冒烟测试**
   - 每个场景必须实现 `runFallback`，确保在 `LLM_MODE=mock` 下能跑通主干业务闭环；同时配备独立的 AI 评测集（Eval Cases），每次修改 Prompt 或升级模型版本前自动回归。
6. **数据库承担最终防线，时区读写严格分离**
   - 并发冲突靠唯一键、行锁或 GiST 排他约束兜底；数据库会话强制 `UTC`，所有面向业务与用户的日期切片（如营业时间、`YYYY-MM-DD`）统一经 `time.ts` 按 `Asia/Shanghai` 转换。
7. **异步副作用遵循事务发件箱（Transactional Outbox）模式**
   - 状态变更与 `enqueue` 必须在同一个数据库事务中提交；Job 处理器执行前必须重读业务记录最新状态，保证天然幂等。
8. **遵循“三次法则（Rule of Three）”演进抽象**
   - 不要在只有 1 个场景时过度设计大一统业务表；先在第二个同构场景（如家政保洁）中验证哪些逻辑真正重复，再下沉为 `core/capabilities/*` 能力模块。

---

## 三、快速开发新业务场景的技术架构方案与 Roadmap

银滩平台规划的后续场景可以分为两类业务形态：
- **同构场景（预约履约型）**：如**家政保洁（`cleaning`）**、**上门维修（`repair`）**——核心链路同样是“需求沟通 → 匹配服务/报价 → 选定时间与服务人员 → 提案确认 → 服务商接单 → 履约评价”。
- **异构场景（线索/多阶段订单型）**：如**银滩租房（`rental`）**、**旅居接待（`stay`）**——核心链路是“偏好筛选 → 房源/套餐富媒体卡片 → 预约看房/提交意向线索 → 顾问跟进/多阶段签约”。

### 3.1 目标多场景平台架构蓝图

在保留现有 `src/core/` 全部优点的前提下，只需补齐 **“供给方（Provider）+ 入口路由（Entry）+ 可选业务能力包（Capabilities）”** 三块拼图，即可让开发一个新场景缩短到 **2～3 天**：

```text
┌─────────────────────────────────────────────────────────────────────────┐
│ 1. 统一对话外壳与动态路由层 (src/app + src/components)                   │
│  - 入口解析 /?s=<scene>&p=<providerId>（菜单/带参二维码/分享链接）       │
│  - 通用对话壳 ChatApp + 按场景动态加载 Header / Welcome / MerchantPanel │
│  - 统一业务动作网关 /api/scenes/[scene]/actions/[action]                 │
└───────────────────────────────────┬─────────────────────────────────────┘
                                    ▼
┌─────────────────────────────────────────────────────────────────────────┐
│ 2. 业务场景插件层 (src/scenes/<sceneId>/) —— 每个新业务只写这一层         │
│  ├─ haircut/   （理发到店预约：发型库卡片 + 选时段卡 + 到店核销）        │
│  ├─ cleaning/  （家政上门保洁：户型/时长估价 + 地址采集 + 上门派单）      │
│  ├─ repair/    （水电维修：故障描述/图文诊断 + 上门勘察提案）             │
│  └─ rental/    （银滩租房：海景/楼层/预算筛选 + 房源卡 + 看房线索）       │
└───────────────────────────────────┬─────────────────────────────────────┘
                                    ▼
┌─────────────────────────────────────────────────────────────────────────┐
│ 3. 可选业务能力层 (src/core/capabilities/) —— 按需组合，不强行大一统     │
│  ├─ appointment/ （时段切片、资源排班、提案签名、超时取消、行前提醒）     │
│  ├─ lead/        （意向线索收集、顾问分配、看房/回访状态流转）            │
│  └─ review/      （星级评价卡片 + AI 一句话追问摘要）                     │
└───────────────────────────────────┬─────────────────────────────────────┘
                                    ▼
┌─────────────────────────────────────────────────────────────────────────┐
│ 4. 平台核心运行时 (src/core/)                                            │
│  ├─ provider/    （跨场景服务商/门店、成员角色权限、入驻状态） [待新增]   │
│  ├─ entry/       （场景与供给方上下文解析、跨场景意图分流）     [待新增]   │
│  ├─ trace/       （AgentTrace 调用链、Token/延迟统计、离线评测）[待新增]  │
│  └─ 已有内核：scene / agent / workflow / jobs / tokens / conversation    │
└─────────────────────────────────────────────────────────────────────────┘
```

---

### 3.2 分阶段演进 Roadmap（4 个阶段稳步落地）

#### Phase 0：底座去单场景耦合与供给方抽象（约 4～5 天，接第 2 个场景或第 2 家店前必做）
**核心目标**：消除当前代码中“默认只有一家理发店、外壳只认理发”的硬编码，同时修复多商家越权隐患（详见 `PLATFORM_ASSESSMENT.md` 中的 M0+S0）。

1. **核心层新增 `Provider`（服务供给方）模型**
   - 在 `schema.prisma` 核心段新增 `Provider`（名称、电话、地址、坐标、营业时间、企业微信 Webhook、开通的 `sceneIds`）与 `ProviderMember`（`userId`、`providerId`、`role: OWNER | STAFF`）。
   - 理发店的 `Shop` 退化为 `HaircutShopProfile`（仅存理发专属扩展配置，外键关联 `providerId`），商家绑定、商家签名链接和商家鉴权全部下沉到 `src/core/provider/`，且**鉴权强制以业务单据上的 `providerId` 为准**。
2. **入口上下文解析（`src/core/entry/`）与会话隔离升级**
   - 支持 URL 参数 `/?scene=cleaning&p=prov_xxx`（对应微信公众号不同菜单项或线下门店带参二维码）。
   - `Conversation` 唯一键从 `@@unique([userId, sceneId])` 升级为按 `(userId, sceneId, providerId)` 隔离，防止同一用户逛不同门店或不同业务时串草稿。
3. **页面外壳与初始化接口去理发化**
   - 在 `Scene` 接口上扩展 `bootstrap(ctx)` 方法：由各场景自己返回首屏欢迎卡片/精选数据與进行中单据，替代当前硬编码查询发型的 `route.ts`。
4. **生产级基础设施补齐**
   - 将 `http.ts` 中的进程内内存限流改为基于 PostgreSQL（或 Redis）的跨实例滑动窗口限流；补齐 `Job`/`SmsCode`/`NotifyLog` 的定时过期清理任务。

---

#### Phase 1：上线第 2 个场景「家政保洁 `cleaning`」并沉淀 `appointment` 能力包（约 1～1.5 周）
**核心目标**：选择与理发最接近的**上门保洁**作为第二个标杆场景，验证多场景并行，并按“三次法则”抽取出通用预约能力包。

1. **抽取 `src/core/capabilities/appointment/`**
   - 将 `availability.ts`（营业时段计算、空闲排期）和 `booking.ts`（提案签名令牌、幂等创建、超时自动过期、提前提醒、完成后触发评价）中的通用骨架抽为参数化能力函数。
   - 差异点通过策略注入：
     - **理发（到店型）**：履约地点为门店地址，资源为 `Stylist`，时长 = `单人时长 × 人数`。
     - **保洁（上门型）**：履约地点为用户输入的小区楼栋（银滩片区），资源为保洁阿姨，时长/价格按“户型面积或小时数（如日常保洁 3 小时起 / 开荒保洁按平米）”计算。
2. **统一确定性提交网关**
   - 新增通用路由 `/api/scenes/[scene]/commit`（或 `/api/appointments`），根据签名令牌内的 `sceneId` 分发到对应场景的确认落库函数，新场景无需再手写顶层 `src/app/api/*` 路由。
3. **补齐 AI 可观测性与回归评测（`AgentTrace` + `evals`）**
   - 在 `runner.ts` 记录每轮对话的 `sceneId`、耗时、输入/输出 Token、调用的工具列表、是否触发降级，落入 `AgentTrace` 表。
   - 为 `haircut` 和 `cleaning` 各建立 15～20 条典型对话评测脚本（`scripts/eval-scenes.ts`）。

---

#### Phase 2：扩展异构场景「银滩租房 `rental` / 旅居服务 `stay`」与平台总入口分流（约 2 周）
**核心目标**：支持非标准预约类的线索撮合与多阶段服务，并提供公众号“平台总助手”统一分流入口。

1. **新增 `src/core/capabilities/lead/`（线索与预约看房能力包）**
   - 针对租房场景：状态机定义为 `NEW（新意向）→ CONTACTED（顾问已接洽）→ VIEWING_SCHEDULED（已约看房）→ CLOSED_WON / CLOSED_LOST`。
   - AI 工具聚焦于：`searchListings`（按预算、一室/两室、是否海景、暖气/电梯、长租/短租检索房源卡片）、`updateRentalPreference`（更新找房偏好草稿）、`proposeViewing`（生成看房/咨询确认卡，触发手机号验证并推送给房产顾问）。
2. **轻量级跨场景意图路由器（Router Agent / 规则前缀）**
   - 当用户从垂直菜单进入（如点击服务号菜单【预约理发】或【找保洁】），直接锁定 `sceneId`，无需意图路由。
   - 当用户从服务号主入口【银滩 AI 管家】进入且未指定场景时，前置一层极轻量的场景分发器（优先关键词规则，未命中用低延迟小模型分类），识别出意图后自动切换到对应 `sceneId` 或下发场景切换卡片。
3. **微信正式服务号类目模板映射表**
   - 在 `wechat.ts` 将通知抽象为 `(sceneId, event) -> templateId + fieldMapper`，不同业务场景配置各自申请通过的微信类目模板，互不干扰。

---

#### Phase 3：多商家自助运营与规模化治理（持续迭代）
- **独立轻量运营后台（`/admin`）**：面向平台管理员与入驻商家的表单式后台（独立于聊天页），管理 `Provider` 入驻审核、服务目录、房源/发型图库直传阿里云 OSS、人员排班与休假、服务质量看板（接单耗时、确认率、差评率）。
- **内容合规闭环**：商家上传图文与用户自由输入接入阿里云内容安全适配器（替换 `moderation.ts` 占位实现）。

---

### 3.3 标准实战手册：未来新增一个业务场景的 7 步开发 SOP

完成 Phase 0 后，团队每增加一个新业务场景（以 `src/scenes/cleaning/` 为例），只需严格按以下 **7 步清单** 填空，**零修改 `src/core/`**：

| 步骤 | 目标文件（示例 `cleaning`） | 具体开发内容 |
|---|---|---|
| **Step 1：定义数据表** | `prisma/schema.prisma` | 增加带场景前缀的业务表（如 `CleaningService`、`CleaningOrder`），关联核心 `User` 与 `Provider`，编写迁移并补充 `seed.ts` 演示数据。 |
| **Step 2：定义协议与槽位** | `src/scenes/cleaning/cards.ts` | 用 Zod 定义 `cleaningActionSchema`（卡片交互动作）、`CleaningSlots`（如户型、面积、片区地址、日期时间）以及场景专属卡片数据结构，实现 `formatCleaningCardNote` 供 LLM 阅读历史卡片。 |
| **Step 3：声明状态机与通知** | `src/scenes/cleaning/workflow.ts` | 基于核心 `WorkflowSpec` 填写状态流转表 `rules`、取消时限 `guard` 以及事务内发件箱 `effects`（自动获得行锁、幂等与事件审计）。 |
| **Step 4：编写确定性领域逻辑与工具** | `src/scenes/cleaning/domain/*` + `tools.ts` | 用 `defineTool` 定义 4～6 个 `read` / `propose` 工具（如 `listCleaningPackages`、`checkCleaningSlots`、`updateCleaningDraft`、`prepareCleaningOrder`）。 |
| **Step 5：编写提示词与离线回退** | `src/scenes/cleaning/prompt.ts` + `fallback.ts` | 编写 `buildCleaningSystemPrompt(ctx)`（注入时间、价目表、当前草稿缺失项），并实现确定性动作分发 `runCleaningAction` 与无模型兜底 `runCleaningFallback`。 |
| **Step 6：实现专属卡片 UI** | `src/scenes/cleaning/ui/*` | 实现场景专属 React 卡片组件（如保洁套餐卡、上门地址与时段选择卡），导出 `cleaningCardRenderers`。 |
| **Step 7：一行注册与四件套验收** | `src/scenes/index.ts` + `src/scenes/ui.ts` | 在服务端 `entries` 注册 `cleaningScene`（经 `defineScene` 启动自检），在前端 `merge` 注册 `cleaningCardRenderers`；运行 `lint` + `typecheck` + 场景单测 + 端到端冒烟完成上线。 |

---

### 总结建议

1. **当前理发 MVP 无需推翻重来**：它在 **Agent 安全范式（只读/提案 + 签名令牌 + 确定性落库）**、**双通道交互** 和 **Core/Scene 依赖隔离** 上已经建立了非常扎实的标准样板。
2. **下一步最关键的动作是执行 Phase 0（约 4～5 天）**：先把 `Provider`（服务供给方）、`Entry`（入口解析）和分布式限流补进 `src/core/`，把页面外壳从“理发专用”变成“按场景 `bootstrap` 驱动”。做完这一步后，无论是**横向复制保洁/维修/租房场景**，还是**纵向接入银滩多家理发商户**，都能在保持代码整洁的前提下快速规模化推进。