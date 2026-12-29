# Agentic 岗位求职冲刺 + 银滩旅居租房落地双轨实战方案

> **核心策略：一鱼两吃、主次分明（85/15 原则）**。
> 第 1 周把 85% 精力聚焦在**拿下 Agentic 应用开发全职 Offer**，将现有的 [`yintan-barber`](file:///home/antigravity/yintan-barber) + 新增的 `scenes/rental`（PostgreSQL 混合 RAG + 确定性工作流）打磨成**生产级面试王牌项目**；第 2 周起投递面试的同时，利用碎片时间低成本跑银滩流量测试与本地合伙人验证，再用真实用户日志反哺面试复盘。

---

## 一、战略定调：为什么这个项目是你的面试杀手锏？

2026 年招聘 **Agentic 应用开发 / AI 应用工程师** 时，面试官最怕遇到两种候选人：
1. 只会调 API 或拖 Dify/Coze 流程的“套壳选手”；
2. 只会背八股文、没有真实业务落地的“纯纸面选手”。

而你手头这套项目（**单底座双场景：轻履约理发 + 重履约旅居租房 RAG**）天然击中了高级 Agentic 岗位的全部核心考点：

```mermaid
flowchart LR
  P["同一套 Agentic 平台底座"] --> S1["场景1：理发预约（轻履约）"]
  P --> S2["场景2：银滩旅居租房（重履约 + RAG）"]
  S1 --> V1["验证：双通道 · 卡片流 · 状态机 · 并发防超卖"]
  S2 --> V2["验证：插件化复用 · 混合RAG · 软硬数据分离 · 离线评测"]
  V1 --> JOB["核心目标：拿下 Agentic 全职高薪 Offer"]
  V2 --> JOB
  S2 -.->|"第2周起轻量化并行"| BIZ["副线目标：自有2套房验证流量与本地合伙人"]
```

> [!IMPORTANT]
> **第 1 周绝对红线（防止精力跑偏）**：
> - **做**：能直接写进简历、能在面试时打开链接演示、能扛住技术深挖的硬核工程点（RAG、Trace、Eval、安全边界、多场景复用）。
> - **不做**：不在第 1 周抠前端像素级动效、不办阿里云短信/正式服务号企业资质、不重构理发外壳、不急着到处见线下合伙人或大批量写自媒体文案。

---

## 二、面试能力盘点：现有优势 vs 第 1 周必须补齐的 4 个“高 ROI 加分项”

对照国内互联网/AI 创业公司 **Agentic 应用开发工程师** 的真实面试大纲，逐项拆解你的项目现状：

| 面试核心考察维度 | 现有代码已具备（直接能讲） | 第 1 周必须补齐（最高面试 ROI） |
|---|---|---|
| **1. Agent 架构与编排** | 自研轻量工具循环 [`runner.ts`](file:///home/antigravity/yintan-barber/src/core/agent/runner.ts)、多场景插件契约 [`scene.ts`](file:///home/antigravity/yintan-barber/src/core/scene.ts)、ESLint 分层隔离 | 真正跑通第 2 个场景 `scenes/rental`，证明插件架构**不是纸上谈兵** |
| **2. 安全边界与防幻觉** | 零写库工具守卫 [`tool.ts`](file:///home/antigravity/yintan-barber/src/core/agent/tool.ts)、HMAC 提案令牌、Zod 强校验 + `stripNullishFields` | **修复多店铺 P0 越权漏洞**（[`merchant.ts`](file:///home/antigravity/yintan-barber/src/scenes/haircut/domain/merchant.ts) / [`booking.ts`](file:///home/antigravity/yintan-barber/src/scenes/haircut/domain/booking.ts)），并在租房场景从零贯彻多房东隔离 |
| **3. RAG 知识库与检索** | 暂无 | **新增 `src/core/rag` 原生混合检索**（Markdown 切片 + 百炼 `text-embedding-v3` + 元数据过滤 + 语义/关键词 Hybrid + 引用溯源），明确“软知识走 RAG、硬价格档期走 SQL” |
| **4. 确定性工作流与并发** | 行锁状态机 [`workflow.ts`](file:///home/antigravity/yintan-barber/src/core/workflow.ts)、GIST 防撞单、事务内发件箱 [`jobs.ts`](file:///home/antigravity/yintan-barber/src/core/jobs.ts) | 租房复用同一引擎，实现 `daterange('[)')` 防重租约束 + 长短租跨季确定性算价 |
| **5. 可观测性与成本控制** | 暂无（当前 [`runner.ts`](file:///home/antigravity/yintan-barber/src/core/agent/runner.ts#L71) 未统计 Token 与耗时） | **新增 `AgentTrace`（约 2 小时）**：开启 `stream_options: { include_usage: true }`，落库记录每轮 TTFB、总耗时、工具调用轨迹、Prompt/Completion Token、是否降级 |
| **6. 离线评测（Eval）** | 仅单元测试 [`scene.test.ts`](file:///home/antigravity/yintan-barber/scripts/scene.test.ts) 与冒烟测试 | **新增 `scripts/eval-agent.ts`（约 3 小时）**：15–20 条真实业务用例，自动统计工具调用准确率、槽位抽取率、RAG 召回率、无依据防幻觉拒答率、P95 延迟——**直接产出简历量化数据！** |
| **7. 降级韧性与体验** | 确定性按钮快车道 + 20s 超时自动降级规则引擎 + NDJSON 流式卡片 | 部署 **Vercel + Neon 在线演示地址** + 录制 90 秒演示视频（面试现场可扫码体验） |
| **8. 生态视野（MCP/框架选型）** | 直连 OpenAI SDK，未用 LangChain/Dify | 整理清晰的选型对比论据（为何不用重框架、如何无缝把 `defineTool` 暴露为 MCP Server） |

> [!TIP]
> 很多资深面试官问完 RAG 后，下一句必问：**“你改完 Prompt 或切片策略后，怎么量化判断效果变好了还是变差了？线上 Token 暴涨或延迟变慢你怎么定位？”**
> 加上 `AgentTrace`（~2 小时）和 `scripts/eval-agent.ts`（~3 小时），你的工程成熟度会立刻甩开 80% 同级竞争者。

---

## 三、第 1 周（7 天）科学作战路线图

```mermaid
flowchart TD
  D1["Day 1：吃透底座 + 修多店安全漏洞"] --> D2["Day 2：核心 RAG 底座 + 租房数据域与算价"]
  D2 --> D3["Day 3：scenes/rental Agent 插件与百炼联调"]
  D3 --> D4["Day 4：极简 /rental 演示页 + 房东审批与锁档"]
  D4 --> D5["Day 5：AgentTrace 观测 + Eval 评测 + 在线部署"]
  D5 --> D6["Day 6：简历重构 + 8大高频面试题逐题过关"]
  D6 --> D7["Day 7：全真模拟面试 + 90秒录屏兜底 + 锁定投递清单"]
```

### 每日精确拆解（每天按 6–8 小时高效投入设计）

#### Day 1：源码贯通 + 热身修 P0 安全洞（打牢底气）
- **上午（理解底座）**：按 [`yintan_barber_dev_guide_v2.md`](file:///home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/a18135b6-23a6-4c99-ba94-3bac332e49e4/yintan_barber_dev_guide_v2.md) 的 8 文件精读路线读完核心代码，本地完整跑通 `db:local` → `dev` → `test:scene` → `smoke`。
- **下午（动手热身）**：修复 [`merchant.ts`](file:///home/antigravity/yintan-barber/src/scenes/haircut/domain/merchant.ts#L17-L23) 与 [`booking.ts`](file:///home/antigravity/yintan-barber/src/scenes/haircut/domain/booking.ts#L104-L115) 的多店铺 `shopId` 鉴权/落库漏洞，并补充“跨店越权必须返回 403”的单测。
- **晚间 30 分钟（副线素材）**：随手用备忘录记下你 2 套银滩房的真实基础信息与常见租客问题（不用排版，够做首批知识库即可）。
- **当日验收**：能脱稿画出全系统分层图与对话/交易两条时序图；`typecheck` / `lint` / `test:scene` / `smoke` 全绿。

#### Day 2：实现 PostgreSQL 原生混合 RAG + 租房确定性核心域
- **上午（核心层 RAG）**：
  - 在 `prisma/schema.prisma` 新增 `KnowledgeDoc`、`KnowledgeChunk` 及租房 6 张表（含 `rental_stay_no_overlap` GIST 排他约束迁移）。
  - 实现 `src/core/rag/{chunk,embed,ingest,search}.ts`（Markdown 切片 + 百炼 `text-embedding-v3` + 元数据过滤 + 语义 0.7 / 关键词 0.3 混合打分 + 无 Key 降级）。
  - 实现 `scripts/kb-sync.ts`（`sha256` 增量同步），准备 4 篇银滩真实选区/小区/生活/2套房 Markdown 资料并成功导入。
- **下午（租房核心域）**：
  - 实现 `src/scenes/rental/domain/{pricing,availability,tokens,host,order,handlers}.ts` 与 `workflow.ts`。
  - 编写单测覆盖：长短租跨淡旺季算价、90 天季租折扣、`RentalBlock` 线下占档拦截、并发抢同档期 409 防重租、RAG 混合检索命中测试。
- **当日验收**：核心业务域与 RAG 检索全部通过自动化单测。

#### Day 3：完成 `scenes/rental` Agent 插件 + 接入真实百炼大模型调优
- **上午**：实现 `scenes/rental/{cards,prompt,tools,fallback,index}.ts`（含 `searchRentalKnowledge` 只读 RAG 工具及 6 个业务工具），并在 `src/scenes/{index,cards,ui}.ts` 完成注册。
- **下午**：配置真实 `DASHSCOPE_API_KEY`（`qwen-plus` + `text-embedding-v3`），实测 10 组真实旅居复杂问句（如“带老人冬天住 3 个月哪片有供暖、这两套哪套合适、多少钱”），观察模型工具调用顺序并微调 `prompt.ts` 与工具 `description`。
- **当日验收**：`npm run lint` 零跨场景耦合报错；AI 能稳定协同调用 RAG 查小区 + 关系表查档算价 + 出提案确认卡，且问未收录小区时不瞎编。

#### Day 4：搭建极简 `/rental` 页面与房东工作台（克制 UI，重闭环）
- **上午**：复用理发页的视觉风格，搭建 `src/app/rental/page.tsx` 与 `/api/rental/*` 路由，实现租客侧核心卡片（2 套房对比卡、详情卡、空房日历算价卡、确认卡、凭证卡）。
- **下午**：实现房东模式（`/rental?m=<orderId>&t=<sig>` 一键确认/拒绝，以及 `/rental?m=calendar` 手动录入/删除线下占档 `RentalBlock`），补齐租房端到端冒烟脚本。
- **当日验收**：在手机/浏览器中完整走通「问小区攻略 → 看房对比 → 选日期算价 → 约看房 / 交入住意向 → 房东确认 → 手动锁档防撞单」。

#### Day 5：装上“面试双王牌”——`AgentTrace` + `Eval` 评测 + 上线演示
- **上午（可观测性 `AgentTrace`）**：
  - 新增 `AgentTrace` 表（记录 `sceneId`、模式 `action/llm/fallback`、TTFB、总耗时、工具调用明细 JSON、`promptTokens`、`completionTokens`、是否出错）。
  - 在 [`runner.ts`](file:///home/antigravity/yintan-barber/src/core/agent/runner.ts) 接入流式 `include_usage: true` 并异步落库，顺手加一个轻量只读接口或 CLI 报表输出统计均值/P95/单轮成本。
- **下午（离线评测 `scripts/eval-agent.ts`）**：
  - 编写 **20 条覆盖理发 + 租房的黄金评测集**（意图与工具选择、槽位提取、RAG 召回 Top-K、越界/无知识拒答防幻觉、多轮改期），分别跑一次并留存真实对比数据（例如优化 Prompt/混合权重前后的准确率提升）。
- **晚间（上线免费演示）**：部署至 Vercel Hobby + Neon（或阿里云香港轻量），确认手机微信打开 `/ `（理发）和 `/rental`（租房）均流畅可用。
- **当日验收**：拿到**线上可体验链接** + **一份有真实数字的 Eval & Trace 报表**。

#### Day 6：简历精修 + 面试核心题库攻关
- **上午**：重写简历（把双场景 Agentic 平台作为头号项目，融入第 5 天跑出的真实指标；同步梳理过往工程经验与 AI 应用工程的结合点）。
- **下午**：精练下方 **第四章的 8 大高频深挖题**，每一题做到“先给 30 秒结论，再结合自己写的代码细节展开 2 分钟，最后说清边界与权衡”。
- **当日验收**：简历定稿（PDF 排版清爽，1–2 页）；白板架构图能在 3 分钟内讲透。

#### Day 7：全真模拟面试 + 录屏兜底 + 启动投递名单
- **上午**：录一段 **90 秒无废话双场景演示视频**存手机里（面试现场可演示真机，网络不佳时切视频兜底）；针对自己简历上的每一行字做自我反问（我也可以充当技术面试官对你进行全真模拟深挖）。
- **下午**：整理第 2 周首批投递清单（分三档：大厂 AI 应用/业务智能体团队、垂直行业 AI 创业公司、传统软件/电商转型 AI Agent 团队），准备针对性的投递招呼语。
- **当日验收**：一切就绪，第 2 周周一上午开始正式投递。

---

## 四、面试实战武器库

### 4.1 简历核心项目表述参考模板（直接按实际数据填空）

> **项目名称：多场景本地生活 Agentic 服务平台（微信生态 · 商业试点）**
> **技术栈**：Next.js 16 (App Router) / TypeScript / PostgreSQL / Prisma / 阿里云百炼 (`qwen-plus` + `text-embedding-v3`) / Zod / SSE-NDJSON
> - **插件化 Agentic 架构**：抽象场景无关核心内核（对话管线、工具循环、行锁状态机、PostgreSQL `SKIP LOCKED` 异步任务队列）与业务插件契约（`Scene`），通过 ESLint 静态约束阻断跨层耦合，3 天内将底座从“理发预约”零侵入扩展至“旅居租房”双场景。
> - **防幻觉与确定性交易护栏**：落地「AI 提议 + 人类确认 + 代码执行」范式，编译期限制大模型仅可调用 `read/propose` 工具；通过单源 Zod→JSON Schema 与 `stripNullishFields` 清洗模型空值参数，使用 10 分钟 `HS256` 提案令牌 + 数据库 GIST 排他约束根除幻觉下单与并发超卖/重租。
> - **PostgreSQL 原生混合 RAG**：针对银滩小区与房源定制问答，区分“软知识（RAG）”与“硬事实（SQL 实时档期与跨季算价）”，基于增量哈希切分与“元数据过滤 + 向量相似度 + 关键词”混合检索，在零外部向量库成本下实现 `< 5ms` 召回，Top-4 检索命中率达 `XX%`（按 Day 5 实测填）。
> - **可观测、降级与离线评测体系**：设计确定性交互快车道（高频点击 0 Token）+ 20 秒超时自动降级规则引擎；构建 `AgentTrace` 全链路追踪与 20 用例离线 Eval 套件，推动工具调用准确率由 `XX%` 提升至 `XX%`，单轮平均成本控制在 `¥0.0X`。

### 4.2 Agentic 岗位 8 大必考深挖题（与本项目精准绑定）

| # | 面试官高频追问 | 高分应答主线（直接落回你的代码） |
|---|---|---|
| 1 | **为什么不用 LangChain / LangGraph / Dify / Coze，而是直接用 OpenAI SDK 自己写循环？** | ① 商业交易类 Agent 难点不在复杂图编排，而在**确定性护栏、流式富媒体卡片协议、数据库事务与可控降级**；② 自研 [`runner.ts`](file:///home/antigravity/yintan-barber/src/core/agent/runner.ts) 仅 140 行，无黑盒抽象、排错直达源码、方便统一做 `stripNullishFields` 容错与 `AgentTrace` 埋点；③ 同时明确边界：若未来出现长周期多 Agent 异步协作与人工审批中断恢复（Human-in-the-loop Checkpoint），再按需引入 LangGraph 或 Temporal。 |
| 2 | **怎么防止大模型幻觉乱下单、报假价格、编造不存在的房源或小区？** | 讲清**四道防线**：① 结构级禁写（[`defineTool`](file:///home/antigravity/yintan-barber/src/core/agent/tool.ts) 启动期只允许 `read/propose`）；② 数据隔离（卡片数据由工具查库生成，模型只看压缩摘要；价格和空档由代码现算，不进 RAG）；③ 密码学防篡改（提案签发 HMAC 令牌，提交接口只信令牌）；④ RAG 强约束（检索为空或分数低于阈值时明确拒答并引导拨打房东电话）。 |
| 3 | **RAG 召回不准或答非所问，你怎么优化？** | ① 先看**知识治理与切分**：Markdown 按二级标题语义切分，每块注入文档标题与小区名上下文，避免断章取义；② **混合检索（Hybrid）**：中文地名/小区名（如“大庆二区”“潮汐湖”）纯向量容易漂移，叠加元数据过滤 + 关键词精确匹配显著提升首条命中率；③ **硬事实剥离**：不把高频变动的房态、价格塞进向量库，避免脏知识污染；④ 用 `Eval` 评测集单独衡量 `Recall@K`（检索问题）和 `Faithfulness`（生成忠实度问题），分开定位不盲调 Prompt。 |
| 4 | **对话轮次变长后，上下文和记忆怎么管理？** | 三层记忆分工：① **短期对话窗口**：取最近 16 条消息，且历史卡片通过 `formatCardForLLM` 压缩成一句话，大幅省 Token 防注意力稀释；② **结构化工作记忆**：`Conversation.slots` 持久化当前预约/选房槽位，并在每轮注入无状态 System Prompt；③ **长期知识记忆**：按 `sceneId` 隔离的 RAG 知识库。 |
| 5 | **你们对 MCP（Model Context Protocol）怎么看？现有项目能接吗？** | 本项目的工具定义 [`defineTool`](file:///home/antigravity/yintan-barber/src/core/agent/tool.ts) 已经是标准的“名称 + 描述 + Zod/JSON Schema + 安全等级 `kind`”契约，天然与 MCP Tool 概念同构；若要对接外部生态（如高德地图、天气、日历）或把银滩房源查询暴露给外部客户端，只需在 `core/agent` 加一层薄薄的 MCP Client/Server 适配器即可，业务工具代码零改动。 |
| 6 | **大模型超时、限流或者输出非法 JSON 参数怎么办？** | 讲三层韧性：① **旁路降载**：快捷按钮、卡片点选、选日期走确定性快车道，根本不碰 LLM；② **调用内容错**：单工具 `try/catch` 并将 `formatToolError` 友好的 Zod 错误信息回传模型让其自我修正；`stripNullishFields` 过滤模型乱传的 `null`；③ **兜底降级**：20 秒超时或服务异常自动切规则引擎 `runFallback`，用户依然能走完预约闭环。 |
| 7 | **在多并发或 Serverless（如 Vercel）环境下，怎么保证不超卖、定时任务不丢不重？** | ① **防并发撞单**：行锁状态机 `SELECT ... FOR UPDATE` + PostgreSQL `EXCLUDE USING gist` 排他约束做最后防线；② **防通知丢失与重发**：事务内发件箱写 `Job` 表，响应后 `after()` 秒级消费，每分钟 Cron 兜底；领取任务用 `FOR UPDATE SKIP LOCKED`，5 分钟超时回收、指数退避最多重试 5 次；③ **无 WebSocket 推送**：事件消息入 `Message` 表，前端可见态增量轮询 `?after=lastId`。 |
| 8 | **如何做 Agent 的可观测性、评估（Eval）和成本控制？** | 结合 Day 5 落地的 `AgentTrace` 与 `eval-agent.ts` 讲真实数字：记录每轮 TTFB、工具轮次、Token 消耗；通过“确定性快车道 + 卡片摘要压缩 + `qwen-plus` 性价比选型”压低单次对话成本；每次改 Prompt/切分参数前先跑一遍 20 条黄金评测集防回归。 |

---

## 五、第 2 周起的并行节奏：求职为主，银滩旅居低成本冷启动

第 2 周开始进入**投递 + 等回复 + 面试**周期，其实每天会有不少等待和切换的间隙，非常适合用极低心力并行推进银滩旅居验证：

### 5.1 时间配比建议（第 2 周起）
- **周一至周五白天（85%）**：定向投递、准备目标公司业务研究、参加面试、每场面试后 30 分钟内做错题复盘（若面试官问到你没准备好的 Agent 知识点，当天补齐）。
- **晚间 / 周末（15%，每周累计 4–6 小时）**：推进旅居流量测试与线下伙伴摸底。

### 5.2 银滩旅居获客与线下合伙人的务实落地法

#### 1. 流量获客：先做“低成本内容钩子”，不投钱买量
- **核心思路**：银滩旅居人群（中老年避暑/过冬、亲子短住、自由职业旅居）高度集中在 **小红书、抖音、视频号、本地微信群**。
- **最小动作（每周仅发 2 篇）**：
  - 不发硬广，发**真实攻略型内容**（复用你写进 RAG 知识库的干货！）：例如《乳山银滩过冬/避暑选小区避坑指南：东中西区真实对比》《自有两套银滩海景房长短租实拍与真实生活成本》。
  - 结尾钩子：*“我用 AI 做了个 24 小时银滩选房小助手，可以免费问各小区供暖/买菜/潮湿度，也能直接查我家两套房的淡旺季空档和报价，主页/私信回复【银滩】体验。”*
- **隐藏红利（直接反哺求职！）**：哪怕第 2 周只有 10–30 个陌生人进来聊天，**你就能立刻拿到真实的线上用户 `AgentTrace` 对话日志**！面试时说“我上周刚从小红书引流了几十位真实旅居用户，从 Trace 里发现大家很喜欢问 XXX，导致初版 RAG 召回漏了，我调整了切片和同义词后解决”——这种**真实世界闭环经验**在面试中极难被复制。

#### 2. 找线下合伙人：先按“分工解耦”，用真实订单谈合作
前期切忌一上来就找“全能股权合伙人”（沟通成本极高、极易散伙且拖慢你找工作）。把线下支持拆成两类轻量角色，**全部先走按单结算或成交分润**：

| 伙伴类型 | 解决什么问题 | 怎么找最靠谱 | 合作方式（最低摩擦） |
|---|---|---|---|
| **A. 线下履约管家**（最刚需） | 代为线下带看、交接钥匙、退房验房、协调保洁与家电小修 | ① 所在小区物业熟人 / 门卫 / 保洁大姐；② 之前合作的理发店老板或本地常驻热心邻居 | **按次计费**（如带看一次/交接一次给固定辛苦费，退房保洁按市场价现结），不牵扯股权 |
| **B. 流量 / 房源合伙人**（后续放大） | 持续拍短视频引流，或介绍周边靠谱外地业主把空房挂进来托管 | 小红书/抖音上已经稳定发银滩旅居内容的腰部/尾部本地博主（几千粉最愿意合作），或同小区口碑好的老业主 | **纯结果分润**（成交一单分租金的约定比例）；**等你用自己 2 套房跑出前 1–2 个真实成交后再谈**，拿出跑通的微信 AI 系统演示，对方信任感立马拉满 |

---

## 六、现在最需要你确认的 2 个拍板点（确认完马上开干 Day 1）

为了让这 7 天计划严丝合缝跑起来，你只需先确认两点：

1. **向量存储选型**：按方案采用 **全环境免扩展的 PostgreSQL `Float[]` + Hybrid 混合检索**（完美兼容当前 `npm run db:local`，不折腾本机装 `pgvector`），同时预留 `pgvector` 升级接口——是否确认？
2. **启动方式**：
   - 选项 A：直接按 **Day 1** 开始——先帮你把 [`yintan-barber`](file:///home/antigravity/yintan-barber) 里的多店 `shopId` P0 安全洞修掉并补齐单测，同时把本地环境跑绿；
   - 选项 B：把你 2 套银滩房和小区笔记先发我（或用贴近银滩实际的占位素材），我们直接并轨推进 **Day 1 + Day 2（修安全洞 + 搭好 `core/rag` 与租房核心表）**。
