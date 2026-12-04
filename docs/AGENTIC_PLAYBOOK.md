# Agentic 应用技术评估与脚手架最佳实践

> 基于第一个落地场景“理发预约 MVP”（本仓库 `src/`）的复盘。目标有两个：
> 1. 如实评估当前实现：哪些设计值得沉淀，哪些地方只是 MVP 的权宜做法；
> 2. 提炼一套可复用的脚手架与最佳实践，供租房、保洁、维修、旅居等后续场景直接套用。

---

## 一、总体评估

**结论：架构方向正确，可以作为平台的第一个参考实现。** 业务安全性设计（AI 边界、防超卖、发件箱）已经达到生产要求；但工程化程度（场景抽象、AI 评测、可观测性）仍停留在单场景 MVP，复制到第二个场景前需要先做一次抽象。

| 维度 | 评分 | 说明 |
|---|---|---|
| AI 边界与业务安全 | ★★★★★ | AI 只有只读工具；预约只能由用户点击确认卡触发；服务端只信任签名令牌 |
| 数据一致性 | ★★★★★ | 状态机 + 行锁；PostgreSQL 排他约束防超卖；状态变更与任务写入在同一事务 |
| 可用性 / 降级 | ★★★★☆ | 确定性通道（按钮、卡片）不依赖大模型；LLM 失败自动降级为规则引擎 |
| 可移植性 | ★★★★☆ | Vercel 与阿里云同一份代码；外部依赖全部经适配器；只用标准 PG 能力 |
| 前端交互 | ★★★★☆ | 卡片协议清晰；流式输出；图库全屏层不丢对话状态 |
| 场景可复用性 | ★★★★★ | 核心层 `src/core/` 与场景 `src/scenes/haircut/` 完全分离，依赖方向由 ESLint 强制；任务、卡片渲染、令牌、对话均按场景注册/隔离 |
| AI 质量保障 | ★★☆☆☆ | 冒烟测试只覆盖规则引擎；没有大模型行为评测集 |
| 可观测性 | ★★☆☆☆ | 只有控制台日志 + `NotifyLog`；没有工具调用轨迹、Token、耗时统计 |
| 合规与安全 | ★★★☆☆ | 签名、限流、隐私同意已有；内容安全、正式短信仍是占位实现 |

---

## 二、值得沉淀的设计模式（以后每个场景都应遵守）

### 1. “AI 提议，人确认，代码执行”三段式

```
用户自然语言 → Agent（只读工具） → 提案（签名令牌 + 确认卡） → 用户点击 → 确定性接口 → 状态机
```

- AI 的能力上限由**工具清单**决定，而不是由提示词约束。没有写操作工具，AI 就不可能下单、改单、退款。
- 提案用 HMAC 令牌封装全部业务参数（时间、项目、价格、用户），有效期 10 分钟。确认接口只读令牌，不接收前端传来的价格或时间。
- 对应代码：[tool.ts](../src/core/agent/tool.ts)、[scenes/haircut/tools.ts](../src/scenes/haircut/tools.ts)、[booking.ts](../src/scenes/haircut/domain/booking.ts) 中的 `proposeBooking` / `createBooking`、[tokens.ts](../src/scenes/haircut/domain/tokens.ts)。

### 2. 卡片由工具生成，模型只拿摘要

- 工具返回 `{ result, cards, suggestions }`：`result` 是给模型看的精简文本，`cards` 直接推给前端。
- 价格、图片、时段都来自数据库，模型没有机会“改写”卡片内容，也节省 Token。
- 卡片类型分两层：核心通用卡片（[core/cards.ts](../src/core/cards.ts)）+ 场景卡片（[haircut/cards.ts](../src/scenes/haircut/cards.ts)）。前端按 `type` 查渲染器注册表（[scenes/ui.ts](../src/scenes/ui.ts)），未知类型直接忽略，不会崩溃。

### 3. 双通道：确定性通道 + AI 通道

- 快捷按钮、卡片点击、轮播点选走 `runAction`，**不调用大模型**：零成本、毫秒级、AI 故障时依然可用。
- 只有自由文本才进入 AI 通道。实测大部分预约步骤都能通过点选完成，模型调用量和费用随之大幅下降。

### 4. 数据库是最后一道防线

- 业务规则在应用层先判断一次（体验好），数据库约束再兜底一次（正确性）。例如排他约束 `booking_no_overlap`。
- 状态变更统一经 `transition()`：行锁 → 校验 → 更新 → 事件 → 副作用，全部在一个事务里完成。

### 5. 事务内发件箱（Outbox）+ 可移植任务表

- 通知、提醒、超时都写进 `Job` 表，与业务状态同事务提交；发送失败不影响业务，并按指数退避重试。
- 即时任务用 `after()` 马上执行，延时任务由 `/api/cron/tick` 兜底。触发器可以是 Vercel Cron、cron-job.org、Linux cron，代码不变。
- 处理器执行前重新读取状态，保证重复执行无害。

### 6. 对话即状态日志

- 业务状态变化会往用户的对话里追加一条 `event` 消息（“店家已确认”等）。
- 这样 AI 在后续轮次里看到的是**真实状态**，用户刷新页面也能恢复完整上下文。

### 7. 适配器 + 模式开关

- `LLM_MODE`、`WECHAT_MODE`、`SMS_MODE`、`DEMO_MODE` 让同一份代码在“无任何外部账号的本地环境 → 演示 → 生产”之间切换。
- 没有 API Key、没有短信资质时也能完整演示，这对资质未到位的早期项目非常关键。

---

## 三、当前实现的不足与风险（按优先级）

| 优先级 | 问题 | 影响 | 建议 / 状态 |
|---|---|---|---|
| ✅ P0 | **场景逻辑与通用框架耦合** | 做第二个场景时只能复制粘贴 | **已处理**：抽象 `Scene` 与 `WorkflowSpec`（[scene.ts](../src/core/scene.ts)、[workflow.ts](../src/core/workflow.ts)），理发业务全部收敛至 [src/scenes/haircut/](../src/scenes/haircut) |
| ✅ P0 | **核心反向依赖场景**（`lib/booking`、`lib/cards` 引用理发代码，形成循环） | 抽象会被第二个场景破坏 | **已处理**：`lib` 重命名为 `core`；业务代码迁入场景；ESLint 禁止 `core` 引用 `scenes/components/app`，并禁止场景互相引用 |
| ✅ P1 | **任务类型、令牌载荷、卡片类型写死在核心** | 新场景要改核心代码 | **已处理**：任务处理器注册表（`<sceneId>.<name>`）；通用 `signToken(purpose, payload)`；前端卡片渲染器注册表 |
| ✅ P1 | **一个用户只有一个对话**；`/api/chat` 写死默认场景 | 多场景草稿互相覆盖 | **已处理**：`Conversation` 唯一键改为 `(userId, sceneId)`；对话接口按 `scene` 参数选择场景 |
| ✅ P0 | **工具参数 schema 写了两遍** | 改了一处忘了另一处，模型传参与校验不一致 | **已处理**：[tool.ts](../src/core/agent/tool.ts) `defineTool` 以单一 Zod schema 自动导出 JSON Schema 并统一校验 |
| P1 | **没有大模型评测集**：冒烟测试只覆盖 `LLM_MODE=mock` | 改提示词或换模型后，无法判断是否变差 | 建 30–50 条真实对话用例，断言“调用了哪些工具、参数是什么、有没有编造价格” |
| P1 | **LLM 中途失败的降级会重复输出**：已流式输出部分文字后再降级，规则引擎的回复会接在后面（`runText`） | 用户看到半句 + 一段新回复 | 失败时先发 `reset` 事件让前端清空本轮，再降级 |
| P1 | **规则引擎与 LLM 行为可能不一致**：两套逻辑各自理解用户意图 | 演示时一个样，上线后另一个样 | 规则引擎只保留“降级兜底”定位，长期以 LLM + 评测集为准 |
| P1 | **通知任务非严格幂等**：任务重试时可能重复发送同一条模板消息或短信 | 用户收到重复通知 | 以 `(bookingId, event, channel)` 做去重键写入 `NotifyLog` 后再发 |
| P2 | **会话 slots 后写覆盖**：同一用户并发两个请求时，后结束的请求覆盖前者 | 极少见，前端已防并发 | 对 `Conversation` 加版本号或行锁 |
| P2 | **可观测性不足**：没有记录每轮的工具调用、Token、耗时、降级原因 | 无法定位“AI 为什么这么回答”，也无法核算成本 | 增加 `AgentTrace` 表或接入阿里云 SLS |
| P2 | **进程内限流**、**15 秒轮询**获取新事件 | 多实例下限流失效；状态更新有延迟 | 生产换数据库/Redis 限流；需要实时性时再上 SSE 长连接 |
| P2 | **内容安全、正式短信仍是占位** | 不能正式上线 | 见 [ARCHITECTURE.md](./ARCHITECTURE.md) 第 7 节 |
| P3 | 解析函数（日期、时间、人数）单测覆盖仍较少（已覆盖时间解析的场景参数） | 回归风险 | 为 [parse.ts](../src/core/agent/parse.ts) 补表驱动单测 |

---

## 四、通用 Agentic 应用参考架构

```mermaid
flowchart TB
  subgraph Channel["渠道层（可替换）"]
    H5["H5 对话页"]
    WX["服务号 / 小程序 / 企业微信"]
  end
  subgraph Runtime["Agent 运行时（通用）"]
    IN["入口：鉴权 · 限流 · 内容安全"]
    RT["运行器：上下文组装 · 工具循环 · 流式 · 降级"]
    DET["确定性通道：按钮 / 卡片动作"]
    TR["轨迹记录：工具调用 · Token · 耗时"]
  end
  subgraph Scene["场景插件（每个业务一份）"]
    P["提示词"]
    T["工具（只读 / 提案）"]
    C["卡片类型"]
    SM["状态机 + 副作用"]
    N["通知模板"]
  end
  subgraph Platform["平台能力（通用）"]
    WF["工作流：transition() · 行锁 · 约束"]
    JOB["任务表 / 发件箱"]
    AD["适配器：LLM · 微信 · 短信 · 存储 · 审核"]
    ID["身份：会话 · 手机绑定 · 角色"]
  end
  H5 --> IN
  WX --> IN
  IN --> RT
  IN --> DET
  RT --> T
  DET --> T
  T -->|提案令牌| WF
  WF --> SM
  WF --> JOB --> AD
  RT --> AD
  RT --> TR
```

**分层原则**：

1. **渠道层只负责展示**，不保存业务状态；换渠道（H5 → 小程序）不动下面三层。
2. **运行时与场景无关**：不出现“发型”“预约”等业务词。
3. **场景插件只声明能力**：工具、卡片、状态机规则、通知文案，不自己处理事务和重试。
4. **平台能力负责正确性**：事务、约束、任务、重试、身份。

---

## 五、脚手架建议

> 本节已在本仓库落地，不再是草图。详细目录、依赖规则与新增场景步骤见 [ARCHITECTURE.md 第 3 节](./ARCHITECTURE.md)。

### 5.1 目录结构（已实现）

```
src/
├── core/                       # 核心：与场景无关，ESLint 禁止它引用 scenes / components / app
│   ├── scene.ts                Scene 插件契约 + defineScene
│   ├── workflow.ts             通用状态机引擎 runWorkflowTransition
│   ├── jobs.ts                 任务队列 + 处理器注册（"<sceneId>.<name>"）
│   ├── conversation.ts         对话按 (用户, 场景) 隔离
│   ├── cards.ts                通用卡片 notice + 泛型消息/流事件
│   ├── tokens.ts  phone.ts  session.ts  http.ts  env.ts  db.ts  time.ts  images.ts
│   ├── agent/                  chat.ts（对话管线）、runner.ts（工具循环·降级）、tool.ts（defineTool）、parse.ts
│   └── adapters/               wechat / sms / notifier / moderation
├── scenes/
│   ├── index.ts                服务端注册表：withScene、resolveSceneId、jobHandlers、runDueJobs
│   ├── cards.ts  ui.ts         前端卡片联合类型、卡片渲染器注册表
│   └── haircut/                理发场景：index、cards、prompt、tools、fallback、workflow、domain/、ui/
├── components/                 页面外壳与通用 UI（NoticeCard、CardView 按 type 分发）
└── app/                        页面与 Route Handlers（胶水）
```

### 5.2 场景插件接口（已实现，节选自 [scene.ts](../src/core/scene.ts)、[tool.ts](../src/core/agent/tool.ts)、[workflow.ts](../src/core/workflow.ts)）

```ts
export type ToolKind = "read" | "propose"; // 刻意不提供 "write"，defineTool 运行时也会拒绝

export function defineTool<S extends z.ZodType, Ctx, TCard>(spec: {
  name: string; description: string; kind: ToolKind;
  schema: S;                                   // 唯一来源：服务端校验 + 自动导出 JSON Schema
  run: (ctx: Ctx, args: z.infer<S>) => Promise<{ result: unknown; cards?: TCard[]; suggestions?: string[] }>;
}): ToolDef<Ctx, TCard>;

export interface Scene<Ctx, TSlots, TAction, TCard> {
  id: string;                                  // "haircut"，也是任务前缀与对话隔离键
  actionSchema: z.ZodType<TAction>;            // 按钮 / 卡片动作
  tools: readonly ToolDef<Ctx, TCard>[];
  jobHandlers?: Record<string, JobHandler>;    // 异步任务处理器
  loadContext(user, slots): Promise<Ctx>;
  systemPrompt(ctx): string;
  formatCardForLLM(card): string;
  userMessageForAction(action): Promise<{ content?; cards? }>;
  interceptText?(ctx, text, out): Promise<boolean>;
  runAction(ctx, action, out): Promise<void>;  // 确定性通道
  runFallback(ctx, text, out): Promise<void>;  // 规则兜底 / LLM 降级
}

export interface WorkflowSpec<Status, Action, Entity, Tx, Opts> {
  rules: Record<Action, { from: Status[]; to: Status; actors: Actor[] }>;
  guard?(entity, action, actor, opts): void;
  effects(tx, action, entity, opts): Promise<void>;  // 只能写 Job / 事件消息
}
```

核心运行器负责：用 `z.toJSONSchema()` 生成工具定义、按 `kind` 做白名单检查、工具循环与流式输出、LLM 失败时降级到 `runFallback`。

### 5.3 新场景落地清单（以“保洁上门”为例）

1. **定义业务实体与状态机**：订单状态、谁能做什么动作、每个动作的副作用。先画状态图，再写代码。
2. **找出数据库级不变量**：例如“同一保洁员同一时段不能接两单”→ 排他约束；“同一订单只能评价一次”→ 主键。
3. **设计工具**：只读查询 + 一个 `prepareXxx` 提案工具。检查清单里**没有**任何写操作。
4. **设计卡片**：先复用通用卡片（确认卡、状态卡、通知条），确实需要再加场景卡片。
5. **写确定性快捷操作**：至少覆盖主流程，保证 AI 故障时能走完。
6. **写评测用例**：20 条以上真实说法，断言工具调用和参数。
7. **写通知文案映射**：`{event → title/detail/url}`，渠道适配器不动。
8. **端到端冒烟测试**：复用 `scripts/smoke.mjs` 的模式，覆盖并发、越权、超时。
9. **注册场景**：`src/scenes/index.ts` 加一行、`src/scenes/cards.ts` 并入卡片类型、`src/scenes/ui.ts` 合并渲染器；ESLint 场景隔离规则会自动覆盖新目录。

---

## 六、最佳实践清单

### A. AI 边界

- 工具分为 `read` 和 `propose` 两类；**任何写操作都只能由用户点击触发的确定性接口完成**。
- 金额、库存、时间等关键字段只出现在服务端签名的提案里，前端只回传令牌。
- 工具执行永远以当前登录用户为作用域，不接受模型传入的 `userId`。这样即使遭到提示词注入，也只能看到自己的数据。

### B. 工具设计

- 一个工具做一件事；描述写清“什么时候调用”。
- 参数用 zod 定义一次，同时用于校验和生成模型可见的 schema。
- 工具出错时返回 `{ error: "人能看懂的原因" }` 给模型，让它向用户解释或追问，而不是抛异常中断对话。
- 每轮工具循环设置上限（当前为 4 轮），防止死循环和费用失控。

### C. 对话状态

- 结构化槽位（`slots`）+ 最近 N 条消息 + 卡片摘要，足以支撑大多数服务类场景；首期**不需要向量库**。
- 业务事实（订单状态）以数据库为准，通过事件消息同步进对话，不依赖模型“记住”。
- 一次只问一个缺失字段，并附快捷选项。

### D. 交互协议

- 流式协议使用 NDJSON 事件：`text / card / suggest / error / done`，后续可加 `reset`、`progress`。
- 卡片带 `type`，必要时带 `version`；前端按类型注册组件，未知类型静默忽略。
- 用户的点选也以“可见的精简气泡”写入对话，保证记录完整、可回放。

### E. 降级与韧性

- 每次 LLM 调用设置超时；失败时有确定性兜底路径。
- 外部通知失败不能让业务失败：一律走发件箱。
- 所有异步处理器幂等：执行前重读状态，发送前查去重键。

### F. 数据与工作流

- 状态变更只有一个入口（`transition`），在事务内完成校验、更新、事件、副作用。
- 应用层校验负责体验，数据库约束负责正确性，两者都要有。
- 时间统一存 `timestamptz`，数据库会话时区为 UTC，展示时区在应用层固定。

### G. 安全与合规

- 用户输入、模型输出都过内容安全；页面标注“内容由 AI 生成”。
- 会话、提案、商家链接、绑定链接使用不同用途的签名令牌，并校验用途字段。
- 短信、对话、下单接口分别限流；手机号展示打码；明确数据保留期限。
- 演示开关（`DEMO_MODE`）必须在上线清单中强制关闭。

### H. 可观测性与成本

- 每轮记录：输入长度、调用了哪些工具、参数、耗时、Token、是否降级。
- 核心指标：LLM 错误率与 P95 耗时、降级比例、确认卡转化率（出确认卡 → 实际下单）、通知最终失败数。
- 优先让高频步骤走确定性通道，再考虑换更便宜的模型。

### I. 测试与评测

| 层级 | 内容 | 频率 |
|---|---|---|
| 单元测试 | 解析函数、可用时段计算、状态机规则表 | 每次提交 |
| 端到端冒烟 | 完整业务闭环、并发、越权、超时（规则引擎模式） | 每次提交 |
| AI 评测 | 真实对话用例，断言工具调用与参数、是否编造 | 改提示词、换模型、升级前 |
| 真机走查 | 微信内置浏览器（iOS / Android）、弱网 | 每次发布前 |

---

## 七、演进路线

| 阶段 | 目标 | 关键动作 |
|---|---|---|
| L0 | 单场景跑通闭环 | ✅ 已完成：理发预约 MVP |
| L1（进行中） | 可复制 | ✅ `Scene` 接口与 `core/scenes` 分层（ESLint 强制）；✅ zod 单一 schema；✅ 任务/卡片/令牌/对话按场景注册与隔离；⬜ AI 评测集；⬜ `AgentTrace`；⬜ 通知去重 |
| L2 | 多场景平台 | 多店铺 / 多服务商；场景路由（一个入口识别用户要理发还是保洁）；统一用户中心与订单中心 |
| L3 | 主动式 Agent | 基于历史订单的提醒与推荐（如“上次理发已满 4 周”）；跨场景组合（旅居 = 租房 + 保洁）；仍然坚持“AI 提议、用户确认” |

---

## 八、总结

1. **最重要的经验**：可靠性来自架构，而不是提示词。只要 AI 拿不到写操作工具、关键参数由服务端签名、正确性由数据库保证，模型再怎么出错，也只会影响“说得好不好”，不会影响“做得对不对”。
2. **最划算的设计**：确定性通道 + 卡片点选。它同时降低了成本、延迟和出错率，还让系统在 AI 故障时依然可用。
3. **最需要补的短板**：场景抽象已完成（`src/core` + `src/scenes`），剩下 AI 评测与可观测性。建议在第二个场景上线前补齐 L1 的剩余三项。
