下面基于当前最新代码与本地实测结果（`npm run typecheck`、`npm run lint`、`npm run test:scene`、`npm run test:ui` 均 0 报错通过），从**平台化多场景能力、技术架构、AI Agent 工程、数据与并发可靠性、安全性、工程质量与生产就绪度**六个维度进行评估打分（满分 10 分）。

---

## 一、综合评分总览

| 评估维度 | 评分 | 定位判断 |
| --- | :---: | --- |
| **1. 平台化与多业务场景支持** | **7.2 / 10** | 服务端内核已达平台级，但前端壳层与业务 API 仍深度耦合 `haircut`（处于“1.5 代过渡态”） |
| **2. 技术架构与分层设计** | **8.6 / 10** | 插件契约清晰、依赖单向、代码极简克制（核心+领域约 1,773 行），无过度设计 |
| **3. AI Agent 工程与交互设计** | **8.8 / 10** | `read`/`propose` 安全边界、双通道（确定性+LLM）、Zod 单一事实来源、降级兜底非常扎实 |
| **4. 数据模型、并发与可靠性** | **8.3 / 10** | 行锁状态机 + PG `EXCLUDE USING gist` 防重叠 + `SKIP LOCKED` 异步队列，细节过硬 |
| **5. 安全性与权限隔离** | **7.8 / 10** | 令牌 purpose 隔离、跨店鉴权、Cookie 安全标志到位；但进程内限流与合规审核未生产化 |
| **6. 工程质量与生产就绪度** | **7.0 / 10** | TypeScript/ESLint 零告警、关键边界有单测；但测试面偏窄、无 CI、部分外部适配器为 TODO |
| **综合评分** | **7.9 / 10** | **架构品味很高的中早期产品代码：底座够硬，演进路线明确，距“真正多场景上线”还差最后两层解耦与生产基础设施补齐** |

---

## 二、分维度深度评估

### 1. 平台化与多业务场景支持（7.2 / 10）

这是当前代码**反差最大**的维度：**“后端对话/任务内核”与“外围路由/前端壳层”成熟度不对称**。

#### 做得非常好的部分（平台内核已成型）
- **清晰的插件契约**：`Scene` 抽象了 `actionSchema`、`tools`、`jobHandlers`、`loadContext`、`systemPrompt`、`runAction`、`runFallback`，配合 `defineScene` 在启动期校验场景 ID 格式与工具唯一性。
- **严格的依赖方向**：`core/` 零反向引用 `scenes/`；通过 `index.ts`、`cards.ts`、`ui.ts` 三张注册表隔离服务端、共享类型、客户端渲染器。
- **数据层已预留多场景隔离**：`Conversation` 按 `(userId, sceneId)` 唯一键隔离槽位与消息；`Job` 通过 `<sceneId>.<name>` 命名空间隔离任务处理器（见 `buildJobHandlers`）；`scene.test.ts` 也实测验证了“零理发耦合的新场景”可独立跑通运行时与状态机。

#### 尚未完成平台化的短板（扣分项）
1. **业务 REST API 未场景化**：18 个 API Route 中，除 `chat/route.ts`、`chat/history/route.ts`、`cron/tick/route.ts` 走注册表外，其余如 `session/route.ts`、`bookings/route.ts`、`styles/route.ts`、`merchant/bookings/route.ts` 等共 9 个路由**直接 `import` 了 `scenes/haircut/**`**。
2. **前端通用壳层 `components/` 尚未剥离理发耦合**：
   - `ChatApp.tsx` 直接引入了 `StatusPill`、硬编码欢迎语“精选发型/预约理发/门店地址”、`pick_style`/`picked_style` 动作、`/api/session` 中的 `session.shop` / `featuredStyles`；
   - `MessageList.tsx` 特判了 `picked_style`；
   - `types.ts` 的卡片回调写死了 `onPick(style: StyleItem)` 和 `onPickSlot(...)`；
   - `Gallery.tsx` 与 `MerchantPanel.tsx` 本质上属于 `haircut` 专属页面，却放在通用 `components/` 目录下。
3. **无前端场景路由/切换器**：首页 `page.tsx` 默认只承载单一场景，未提供 `/[scene]` 路由或场景配置下发（欢迎语、快捷入口、商家工作台入口）。

> **结论**：当前新增第二个场景（如保洁/维修），**对话 Agent + 卡片渲染 + 异步任务 + 状态机**可以快速接入，但**首屏初始化、确认下单接口、商家工作台**仍需补齐场景化扩展点。

---

### 2. 技术架构与分层设计（8.6 / 10）

- **边界极其克制**：Route Handler 极薄（校验入参 → 取用户 → 调域服务），复杂逻辑收口在 `core/` 与 `domain/`。
- **抽象粒度恰当**：
  - `runWorkflowTransition` 把“权限检查 → 事务 → 行锁加载 → 状态合法性 → 业务 guard → 落库 → 事务内副作用”抽成泛型引擎，场景只需声明规则表；
  - `handle` 统一异常处理且显式调用 `unstable_rethrow(e)`，避免了 Next.js App Router 常见的吞掉内部控制流错误问题；
  - `env` 使用 Zod 惰性校验，既保证运行期配置强约束，又避免 `next build` 阶段因缺环境变量失败。
- **小瑕疵**：`core/booking/` 是一个重构后遗留的空目录，建议清理。

---

### 3. AI Agent 工程与交互设计（8.8 / 10）

这是整个项目**含金量最高**的部分：

- **架构级防幻觉/防误写边界**：`tool.ts` 将 `ToolKind` 锁死为 `"read" | "propose"`，运行时拒绝任何其他类型。LLM 只能查询或产出带签名的“预约确认卡”，真正写库必须经用户点击后走确定性接口 `createBooking`。
- **Zod 单一事实来源 + 模型兼容防御**：`defineTool` 由 Zod Schema 自动导出 OpenAI Function Calling JSON Schema；`stripNullishFields` 统一清洗兼容模型对可选字段输出 `null` 的常见坑。
- **双通道与优雅降级**：按钮/卡片走 `runSceneAction` 零 LLM 延迟与零 Token 成本；自由文本走 `runSceneLLM`（流式 NDJSON + 最多 4 轮工具循环 + 20s 超时），超时或失败自动降级到场景规则引擎 `runFallback`，用户体验不断链。
- **可改进点**：
  - `runSceneLLM` 每次调用都 `new OpenAI(...)`，可复用单例客户端；
  - 上下文窗口按固定最近 16 条消息截断（`runner.ts`），`Conversation.summary` 字段已建好但尚未启用滚动摘要；
  - 缺少 LLM 调用的 Token 用量、耗时、工具命中率等结构化指标埋点。

---

### 4. 数据模型、并发与可靠性（8.3 / 10）

- **数据库级防超卖/防时段重叠**：在迁移 SQL 中使用 PostgreSQL `EXCLUDE USING gist` 排他约束兜底，代码层在 `createBooking` 捕获 `23P01` 转换为友好的 `409 slot_taken`，同时全链路支持 `idempotencyKey` 幂等防重。
- **状态机并发安全**：`transition` 使用 `SELECT ... FOR UPDATE` 行锁，防止店家确认与超时过期任务并发竞争。
- **可移植异步任务队列**：`processDueJobs` 基于 PostgreSQL `FOR UPDATE SKIP LOCKED` 实现多实例安全领取，支持 5 分钟僵尸锁回收、指数退避重试（2/4/8/16 分钟）与业务事务内原子入队（Transactional Outbox 模式），兼顾 Vercel 与自建阿里云部署。
- **潜在风险点**：
  - 定时任务路由 `tick` 支持 URL query `?key=...` 传 `CRON_SECRET`，容易在反向代理/Nginx 日志中泄露密钥，建议仅保留 `Authorization: Bearer`；
  - `processDueJobs` 在单次循环中串行执行最多 50 个任务，若外部通知接口慢可能导致单次 tick 逼近超时。

---

### 5. 安全性与权限隔离（7.8 / 10）

- **亮点**：
  - 令牌机制设计严谨：`signToken` / `verifyToken` 强制校验 `purpose`，理发场景带 `haircut:` 前缀防跨场景伪造；
  - 提案令牌落地时（`createBooking`）重新校验 `shopId`、`service.shopId`、`style.shopId` 一致性，防跨店篡改；
  - Session Cookie 设置了 `httpOnly`、`secure`（生产环境）、`sameSite: "lax"`（`session.ts`）；
  - 多店商家鉴权经过专项单测验证（拦截跨店越权）。
- **不足**：
  - `rateLimit` 是进程内 `Map`，在 Serverless 或多实例下会失效，且无过期清理机制，长期运行在常驻容器里存在 `buckets` 内存缓慢增长风险；
  - `moderateText` 目前仅检查长度 `> 500`，未接入真实内容安全审核，且未对 AI 输出侧做审核；
  - `demo/fastforward` 等演示接口依赖 `DEMO_MODE` 开关，上线前需确保生产环境严格关闭并有启动校验。

---

### 6. 工程质量与生产就绪度（7.0 / 10）

- **亮点**：
  - 实测 `typecheck`（含 `next typegen`）、`eslint`、`test:scene`（8 项）、`test:ui`（1 项）**全部零警告通过**；
  - 本地开发体验极佳：内置 `embedded-postgres`（`package.json` `db:local`、`cron:local`、`smoke`），一条命令即可拉起完整闭环；
  - 代码可读性高，关键不变量和架构意图都有精准中文注释，无冗余样板代码。
- **短板**：
  - **测试覆盖面偏窄**：目前仅 2 个测试文件（9 个用例），缺少对 `createBooking` 并发冲突/幂等性、`processDueJobs` 重试与回收、各 API Route 鉴权的自动化集成测试；
  - **无 CI/CD 流水线**：仓库缺少 `.github/workflows`，无法在 PR/提交阶段自动门禁 `typecheck + lint + test + build`；
  - **生产外部适配器未补齐**：`sms.ts`（阿里云短信）与 `moderation.ts`（内容审核）明确标注 `TODO(上线前)`；
  - **可观测性薄弱**：全项目仅使用 `console.error` / `console.info`，缺少结构化日志（requestId/sceneId/userId）与告警指标。

---

## 三、分阶段改进优先级建议

| 优先级 | 事项 | 目标价值 |
| :---: | --- | --- |
| **P0（上线前必做）** | 接入阿里云短信与内容安全适配器；移除 `/api/cron/tick` 的 query `?key=` 鉴权；将 `rateLimit` 改为 DB/Redis（或至少加定时清理） | 消除安全与合规硬阻塞 |
| **P1（工程护城河）** | 增加 GitHub Actions CI（`typecheck` + `lint` + `test` + `build`）；补充预约并发/幂等与 Job 队列的数据库集成测试；清理空目录 `core/booking/` | 防止后续多场景迭代回归 |
| **P2（真正多场景化）** | 在 `Scene` 契约中补充前端配置（欢迎语、快捷入口、初始化上下文），将 `ChatApp.tsx` / `types.ts` 去理发化；将 `Gallery.tsx` 与 `MerchantPanel.tsx` 下沉回 `scenes/haircut/ui/`；引入 `/api/scenes/[scene]/*` 或在新增第 2 个场景时再抽公共交易接口 | 完成“从 1 到 N”的真正平台化闭环 |

> **务实建议**：如果当前阶段只有一个理发场景在推进上线，**不要急着做 P2 的过度抽象**——先完成 P0/P1 保证生产稳定；等第二个真实业务场景需求落地时，再以“两个场景的真实共性”驱动 P2 的前端壳层与交易 API 解耦，这样架构演进成本最低、抽象最准。