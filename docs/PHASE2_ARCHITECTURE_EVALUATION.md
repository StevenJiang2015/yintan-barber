# 项目代码架构、工程质量与 Agent 方案综合评估报告

> **评估基线**：分支 `feature/booking-v1`，最新提交 `604cbfb`（涵盖 Phase 0 `54a3124` → Phase 1 `5c23c56` → Phase 2 `0d3d2dd` → Core 增强 `604cbfb`）  
> **评估日期**：2026-12-17  
> **定位结论**：**8.8 / 10（准生产级 MVP+，已具备真机试点与小规模上线条件）**

---

## 一、一句话总评与多维打分

用一句话概括当前版本的整体水准：  
**“底座与业务拆得极干净，交易防撞和权限审计底线很硬，Agent 走‘少调模型、多算确定性、超时优雅收尾’的务实省钱路线；距离完全体主要差真实大模型在线评测、长文件拆分与自动 CI。”**

### 1.1 各维度评分对比（拉取最新提交 `604cbfb` 后）

```mermaid
xychart-beta
    title "各维度工程与架构评估得分（满分 10 分）"
    x-axis ["代码架构与扩展性", "交易安全与并发", "Agent 技术方案", "前端体验与质量", "测试与可观测性"]
    y-axis "得分" 0 --> 10
    bar [9.1, 9.1, 9.1, 8.0, 8.4]
```

| 评估维度 | 上一版 (`0d3d2dd`) | 最新版 (`604cbfb`) | 变化 | 一句话通俗评价 |
|---|---:|---:|---:|---|
| 1. 代码架构与扩展性 | 9.0 | **9.1** | +0.1 | “手机系统 + App”插件架构 + ESLint 硬边界，新增场景级 LLM 配置契约 |
| 2. 交易安全、数据与并发 | 9.1 | **9.1** | — | 数据库 GIST 硬防撞 + 签名确认卡 + 手机号脱敏与跨商户审计，底线很稳 |
| 3. Agent 应用技术方案 | 8.8 | **9.1** | +0.3 | 补齐 25s 整轮超时控制与提前软收尾，理发/房产全场景统一纳入 V5a 价格防幻觉 |
| 4. 前端体验与工程质量 | 8.0 | **8.0** | — | 微信 H5 体验细节到位（无列表 `<video>`、拦截弹层），但个别组件偏长 |
| 5. 测试、评测与可观测性 | 8.2 | **8.4** | +0.2 | 全套单测 + 36 条离线评测全过，`agent-loop` 增至 12 项覆盖超时与并发安全 |
| **综合总分** | **8.6** | **8.8** | **+0.2** | **稳健度明显提升，已补齐最容易在真实线上踩坑的超时与并发写隐患** |

---

## 二、最新提交 `604cbfb` 的 4 项高价值优化解读

这次新合入的提交虽然改动只有 6 个文件（+162 / -45 行），但每一刀都切在**真实生产环境最容易出事故的点**上：

1. **给整轮对话装了“总倒计时 + 提前软着陆”**（`src/core/agent/runner.ts`）
   - **以前的风险**：只限制了单个工具 8 秒超时，如果大模型卡顿或连跑多轮工具，用户可能干等 30~60 秒直到网关报错。
   - **现在的机制**：整轮对话总预算 `TURN_TIMEOUT_MS = 25s`。当剩余时间不足 8 秒时，不等报错，主动切换成“禁用工具模式”让模型立刻输出总结收尾；如果流式请求真的卡死到点，通过 `AbortSignal.timeout` 真正中断底层 HTTP 连接，并平滑降级到规则兜底。
2. **统一 `maxRounds` 语义 + 支持场景独立配置**（`src/core/scene.ts`）
   - 消除了旧代码里 `MAX_TOOL_ROUNDS = 5` 与 `DEFAULT_SCENE_MAX_ROUNDS = 4` 容易看晕的差 1 问题，统一规定 `maxRounds` 就是“最多请求几轮模型（含最后一轮纯文字收尾）”，同时允许不同业务场景通过 `Scene.llm` 自定义轮数和回复字数上限。
3. **修复理发工具隐藏的并发写草稿隐患**（`src/scenes/haircut/tools.ts`）
   - `searchStyles`（会写 `slots.gender`）和 `checkAvailability`（会写 `slots.date`）此前被标为可并发的 `read`，现已修正为顺序执行的 `draft`，彻底消除并发改写用户草稿的竞态风险。
4. **理发场景补齐 V5a 价格事实账本**（`src/scenes/haircut/tools.ts`、`booking.ts`）
   - 理发查询发型、门店价目、生成预约确认卡时，现在都会把精确价格（分）登记到 `ToolFacts`，让老场景也同步享受“AI 报假价自动追加校对提示”的防幻觉护栏。

---

## 三、整体代码架构图（一眼看懂）

整个系统采用 **“共享内核 + 多业务场景插件”** 分层，并用 `eslint.config.mjs` 在编译前强制拦截违规跨层引用：

```mermaid
flowchart TB
    subgraph Entry["用户与商户入口（Next.js App Router）"]
        HPage["/ 理发对话 & /gallery 发型库"]
        RPage["/rental 看房/租房对话（支持 ?p=私域 / ?m=商家工作台）"]
        LPage["/rental/listings 房源库（拦截全屏层 + 独立页双模）"]
    end

    subgraph Scenes["业务场景插件层（彼此物理隔离，严禁互引）"]
        Haircut["scenes/haircut（理发预约插件）"]
        Rental["scenes/rental（买卖看房 / 按天租房 / AI对比插件）"]
    end

    subgraph Core["共享平台底座（src/core，严禁反向引用场景与 UI）"]
        Agent["Agent 运行时 v2：runner / context / verify(V5a)"]
        RAG["共享知识检索：chunk / ingest / IDF-Bigram + 向量混合"]
        Guard["平台治理：provider 鉴权 / quota 原子配额 / AuditLog / AgentTrace"]
    end

    subgraph Data["数据与基础设施（PostgreSQL）"]
        DB["业务表 + GIST 双排他防撞约束 + 向量字段 + 审计与链路日志表"]
    end

    HPage --> Haircut
    RPage --> Rental
    LPage --> Rental
    Haircut --> Core
    Rental --> Core
    Core --> DB
```

**为什么这套架构好维护？**
- 想改房产定价、看房逻辑或商户锁档，只需要看 `src/scenes/rental/`，绝不会把理发预约改坏。
- 想升级大模型能力（如今天的 25s 超时收尾与 V5a 核账），只在 `src/core/` 改一次，理发和房产两个场景同时受益。
- 双态切换（平台聚合 vs 单商户私域）靠服务端解析 `scope` 实现，不靠前端传参碰运气。

---

## 四、Agent 应用技术方案图解（核心竞争力）

当前 Agent 方案没有追风口做复杂的多 Agent 互聊，而是采用了**极度克制、可控、低成本的单体混合架构**：

```mermaid
flowchart LR
    U["用户发消息 / 点卡片"] --> Gate{"是否结构化动作或确定性快路径？"}
    Gate -->|"是（选天数/筛视频/点按钮）"| Fast["0-Token 确定性通道（毫秒级响应、0 费用）"]
    Gate -->|"房源库勾选 2-3 套对比"| Single["单次流式总结（跳过选工具轮、无 tools、V5a 核账）"]
    Gate -->|"自由自然语言咨询"| Quota{"LLM 开启且日配额充足？"}

    Quota -->|"否（mock / 超配额）"| Fallback["增强规则引擎降级（照常检索 RAG + 算价出卡）"]
    Quota -->|"是"| Loop["Agent v2 工具循环（总时限 25s / 上限 5 轮）"]

    subgraph LoopDetail["单轮循环内部护栏"]
        direction TB
        Deadline["剩余 <= 8s 或末轮 -> 强制文字收尾"]
        Exec["工具分组：draft 顺序 -> read 并发(8s) -> propose 顺序"]
        V5A["V5a 事实账本核验（<1ms 抓金额/折扣矛盾）"]
        Deadline --> Exec --> V5A
    end

    Loop --> LoopDetail
    LoopDetail -->|"超时或流中断"| Fallback
    LoopDetail --> Out["流式返回前端 + 异步写入 AgentTrace"]
    Single --> Out
    Fast --> Out
```

### 四重“防瞎编、防超支”护栏

| 护栏 | 解决什么问题 | 实现方式 |
|---|---|---|
| **V0 租户硬隔离** | 私域商户页绝不能推荐竞争对手房源 | 所有查房/对比/详情 SQL 强制附带 `scopeProviderId`，Prompt 套话无效 |
| **V4a 知识依据门控** | 问“银滩地铁2号线/学区房”时不能瞎编 | 检索相关度低于阈值返回 `grounded=false`，配合高频词降权杜绝误命中 |
| **V5a 事实账本核账** | 防止 AI 算错总价、把 7.2 折说成 5 折 | 代码算价后记账，AI 说完后 `<1ms` 正则核对金额与折扣，矛盾即追加校对提示 |
| **签名确认卡 + 配额/超时熔断** | 防止 AI 擅自下单、防止接口卡死或刷爆 Token 账单 | 下单只认 15 分钟 HMAC 令牌；25s 总时限 `AbortSignal` 强中断 + 每日原子配额 |

---

## 五、各维度详细评估与短板分析

### 1. 代码架构与扩展性：**9.1 / 10**
- **优点**：`core / scenes / components / app` 四层边界由 ESLint 自动守护；双态域模型（`SceneScope`、`scopeKey`）和 `Scene.llm` 参数抽象清晰；扩展第 3 个垂直行业场景的模板已经成形。
- **短板**：房产场景内有 3 个文件体量偏大——`MerchantPanel.tsx`（~750 行）、`discovery.ts`（~630 行）、`tools.ts`（~600 行），虽然逻辑清晰，但继续迭代前建议按子职责拆分。

### 2. 交易安全、数据与并发：**9.1 / 10**
- **优点**：看房顾问时段防撞与按天租房套间防重租均落实到 PostgreSQL `GIST` 约束 + `FOR UPDATE` 行锁；线下锁档 `RentalBlock` 同步拦截已有租房单与重叠锁档；商户列表绝不吐明文手机号，显号必记 `AuditLog`。
- **短板**：当前为“无线上收款”的意向单闭环（适合冷启动 MVP），若后续引入定金/押金在线支付，需补充支付回调幂等、退款状态机与资金对账表；`AuditLog` / `AgentTrace` 需规划定期归档。

### 3. Agent 应用技术方案：**9.1 / 10**
- **优点**：今天新增的 25s 总时限、提前软收尾、`AbortSignal` 真中断以及理发/房产全量 V5a 覆盖，把 Agent 运行时从“能跑”提升到了“稳跑”；固定前缀置顶吃 Prompt Cache，房源库勾选对比直走单次无 tools 总结，性价比极高。
- **短板**：向量检索目前是 PG `Float[]` 扫描（适合千级以下房源与文档），大规模扩容时需平滑切到预留接口对应的 `pgvector` HNSW；真实在线大模型（DashScope）还未跑过实测基线。

### 4. 前端体验与工程质量：**8.0 / 10**
- **优点**：严格遵守微信 H5 轻量原则（列表零 `<video>`，全页单实例播放弹窗）；拦截路由 `@overlay/(.)rental/listings` 保证逛房源返回对话不断档；React 19 Lint 与 TypeScript 严格模式 0 错误 0 警告。
- **短板**：UI 自动化测试目前只覆盖理发卡片（`booking-card.test.tsx`），尚未覆盖房源库勾选对比和房产商户工作台交互；缺少 iOS/Android 微信内置浏览器真机手感走查。

### 5. 测试、评测与可观测性：**8.4 / 10**
- **优点**：覆盖“纯函数单测 → 真库并发防撞测试 → 生产 HTTP 全链路冒烟 → 36 条离线黄金评测集”；评测集已经实打实拦截过 4 位无千分位金额正则截断与 RAG 高频城市词误召回两处真实隐患。
- **短板**：尚未接入 GitHub Actions 自动 CI；`eval:rental` 目前主要在 `mock` 模式验证，缺少多轮连续对话（例如“找房 → 换条件 → 租转买 → 约看房”）的真实在线模型压测。

---

## 六、当前最新基线实测结果（Commit `604cbfb`）

| 验证项 | 命令 | 结果 |
|---|---|---|
| TypeScript 类型检查 | `npm run typecheck` | 通过（0 errors） |
| ESLint 规范与架构边界 | `npm run lint` | 通过（0 errors / 0 warnings） |
| 场景与 Agent 核心单测 | `test:scene` / `test:agent` / `test:ui` | 全通过（`agent-loop` **12/12**） |
| Phase 0 / 1 / 2 集成与并发测试 | `test:phase0` / `test:rental` / `test:phase2` | 全通过（6/6、3/3、6/6） |
| 36 条离线黄金评测集 | `npm run eval:rental` | **36/36（100%）** — A 10/10、B 6/6、C 8/8、D 6/6、E 6/6 |
| 生产构建与端到端回归 | `npm run build` / `npm run smoke` / Phase 2 E2E | 构建通过；理发 34/34 零回归；Phase 2 HTTP 10/10 全通过 |

> **顺手发现的小细节**：`data/rental-import.example.json` 目前使用了和默认种子相同的房源 ID（`prop-hj-2b-warm`），且 60 天折扣写为 `0.65`（种子中为 `0.72`）。如果开发者在本地执行完 `npm run rental:import -- data/rental-import.example.json` 后直接跑 `npm run test:rental`，会导致单测第 2 项因折扣值变成 `0.65` 而失败（重新 `npm run db:seed:rental` 可恢复）。后续建议将示例导入文件改为独立示范 ID（如 `prop-demo-import-01`），避免覆盖默认种子数据。

---

## 七、下一阶段（Phase 3）最值得优先投入的 4 件事

| 优先级 | 建议事项 | 预期收益 |
|---|---|---|
| **P0** | 接入真实 DashScope Key 运行 `npm run eval:rental -- --live --out docs/eval-live-report.md` | 验证真实模型的工具选择准确率、首字延迟（TTFT）、缓存命中率与单轮真实成本 |
| **P1** | iOS / Android 微信真机走查 `/rental`、`/rental/listings`、`/rental?m=list` | 确认拦截弹层右滑返回、底部安全区、视频播放弹窗与日期控件在真机无兼容性坑 |
| **P1** | 接入轻量 GitHub Actions CI（跑 `typecheck + lint + test + eval:rental`）并修正示例导入 ID | 每次提交自动守住质量与 36 条评测门禁，避免手动漏跑 |
| **P2** | 拆瘦大文件（拆分 `MerchantPanel.tsx` 与 `discovery.ts`）+ 补房产端核心 UI 组件单测 | 降低后续加功能时的维护成本，为第 3 个业务场景接入和 `pgvector` 升级铺路 |
