# 多租户 Agentic AI 预约服务平台（SaaS 架构参考实现）

> **[English Documentation → README.md](./README.md)** · **Demo Video below:**

https://github.com/user-attachments/assets/fafa3ab3-f529-483d-90bd-97f033b1b66d

https://github.com/user-attachments/assets/d17b24b4-0e3a-48ef-ad4e-56ba7eea807e

[![CI](https://github.com/StevenJiang2015/yintan-barber/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/StevenJiang2015/yintan-barber/actions/workflows/ci.yml)
![Next.js 16](https://img.shields.io/badge/Next.js-16-000000?logo=next.js)
![React 19](https://img.shields.io/badge/React-19-149ECA?logo=react)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)
![PostgreSQL 17](https://img.shields.io/badge/PostgreSQL-17-4169E1?logo=postgresql&logoColor=white)
![Prisma 7](https://img.shields.io/badge/Prisma-7-2D3748?logo=prisma)

一套面向本地服务商家的**多租户 Agentic AI 预约 SaaS 平台**。核心设计哲学只有一句话：

> **AI 负责自然语言理解与提议，确定性代码负责业务校验与落库。**

同一个与业务无关的核心底座（`src/core`）通过 ESLint 静态约束的插件契约（`app/ → scenes/ → core/`），同时承载两个完整的**参考业务插件（Reference Verticals）**：

| 参考业务插件 | 目录 | 演示能力 |
| :--- | :--- | :--- |
| **房产看房与按天租房**（旗舰场景） | [`src/scenes/rental`](src/scenes/rental) | 同城聚合 / 商户私域（`?p=`）双态找房、共享地理混合 RAG、按天阶梯算价、看房时段防撞、房源库勾选 AI 对比、视频按次签名播放、商户工作台与基础报表 |
| **理发预约**（参考验证场景） | [`src/scenes/haircut`](src/scenes/haircut) | 对话选发型 → 预约 → 店家确认 → 双向通知 → 服务完成 → 评价，复用同一套通用底座 |

---

## 解决的真实业务痛点

大多数 AI 对话 Demo 在单人演示环境里看起来很流畅，但一旦接入真实商户、并发用户和计费账单就会迅速失控。本项目直面五个生产难题：

1. **提示词注入与误写库风险** — 绝对不能允许大模型自由文本直接写入核心交易表。
2. **报价幻觉与图文承诺不一致** — 模型口头说“确认卡已生成”，但界面没有确认卡，会直接摧毁商家信任。
3. **Token 与视频 CDN 账单失控** — 无边界多轮调用和公开视频直链很容易击穿小微 SaaS 的毛利。
4. **向量库脏数据与并发撞单** — 价格和实时档期一旦进向量就会给出过期报价；应用层 `if-else` 在并发下必然超卖。
5. **多租户串客与业务强耦合** — 平台想横向扩展到多个服务行业，必须具备强隔离、配额治理和单向插件边界。

---

## 5 个核心工程护栏

| # | 护栏能力 | 生产级实现 | 关键代码 |
| :-: | :--- | :--- | :--- |
| **1** | **零直接写库工具 + 签名确认卡（HITL）** | 编译与启动期将工具锁死为 `read / draft / propose`（**零写库权限**）。所有下单变更必须由用户点击携带短时效 `HS256` 签名令牌的确认卡触发，服务端仅采信签名令牌内的校验字段。 | [`src/core/agent/tool.ts`](src/core/agent/tool.ts)、[`src/core/scene.ts`](src/core/scene.ts) |
| **2** | **确定性事实核验与图文一致性纠错** | `<1ms`、0 Token 校验回复文本中的金额与折扣是否可溯源至本轮工具事实；图文一致性护栏自动拦截“声称已发确认卡但实际未产出”的误报，撤回错误文案并补发可选时段/日历卡。 | [`src/core/agent/verify.ts`](src/core/agent/verify.ts)、[`src/scenes/rental/reconcile.ts`](src/scenes/rental/reconcile.ts) |
| **3** | **Token 与视频 CDN 三层成本护栏** | 按钮与确定性操作走 **0 Token 快车道**；LLM 对话采用**双档模型路由**（轻量模型优先，校验报错自动升档）与 **Prompt Cache 前缀拆分**；视频采用按次短时效签名 URL、2 小时去重、月度 MB 计量与 T+1 流量对账告警。 | [`src/core/agent/`](src/core/agent/)、[`src/core/media.ts`](src/core/media.ts)、[`src/core/video-reconcile.ts`](src/core/video-reconcile.ts) |
| **4** | **语义/交易严格分离与双 GiST 并发防撞** | 价格与实时档期绝不进入向量库；两层**混合 RRF RAG**（向量余弦 + 中文 Bigram 词法融合 + 元数据硬过滤）与 **双 PostgreSQL GiST 排他约束**、`FOR UPDATE` 行锁、`SKIP LOCKED` Outbox 异步队列协同工作。 | [`src/core/rag/search.ts`](src/core/rag/search.ts)、[`src/core/workflow.ts`](src/core/workflow.ts)、[`src/core/jobs.ts`](src/core/jobs.ts) |
| **5** | **多租户隔离、SaaS 配额与架构边界** | ESLint 强制单向依赖，禁止底座反向依赖或跨插件互引；支持聚合/私域双态会话隔离、RBAC 与越权 `AuditLog`、三档年费套餐配额与 7 天宽限降级、微信 AES-256-CBC 安全模式及可信 `X-Real-IP` 原子限流。 | [`eslint.config.mjs`](eslint.config.mjs)、[`src/core/provider.ts`](src/core/provider.ts)、[`src/core/plan.ts`](src/core/plan.ts) |

---

## 系统全景架构

```mermaid
flowchart TB
  subgraph Client["统一入口与前端 H5（Next.js 16 / React 19）"]
    U1["/rental（同城聚合 / ?p= 商户私域）"]
    U2["/rental/listings（拦截层房源库 + AI 对比）"]
    U3["商户工作台（订单 · 房源 · 顾问 · 报表）"]
    U4["/（理发预约参考插件）"]
  end

  subgraph API["Next.js Route Handlers"]
    A1["POST /api/chat（NDJSON 流式）"]
    A2["/api/rental/orders · /blocks · /listings · /media/[id]/play"]
    A3["/api/wechat（带参 QR + AES-256-CBC）· /api/cron/tick"]
  end

  subgraph Core["通用底座 src/core"]
    C1["Agent v2（快车道 · 有界循环 · 事实核验 · 规则降级）"]
    C2["LLM Client（双档 Qwen · Prompt Cache · AgentTrace）"]
    C3["Hybrid RRF RAG（向量 + 词法 + 置信度门控）"]
    C4["SaaS 护栏（套餐配额 · CDN 签名 · RBAC / 审计）"]
    C5["Workflow 状态机（行锁）& Outbox 队列（SKIP LOCKED）"]
  end

  subgraph Plugins["参考业务插件 src/scenes"]
    P1["rental（9 工具 · 双 GiST · 阶梯算价 · 图文纠错）"]
    P2["haircut（7 工具 · 预约状态机 · 评价）"]
  end

  subgraph Data["PostgreSQL 17 & 外部服务"]
    DB[("PG 17（btree_gist · 租户隔离 · Trace · Quota）")]
    EXT["阿里云百炼 Qwen · 微信服务号 · 短信 · OSS/CDN"]
  end

  U1 & U2 & U4 --> A1
  U2 & U3 --> A2
  A1 --> C1 --> P1 & P2
  P1 --> C3 & C4 & C5
  P2 --> C5
  C1 --> C2
  A2 --> P1
  A3 --> C5 & C4 & EXT
  C3 & C4 & C5 --> DB
  C2 & C5 -.-> EXT
```

---

## 本地快速启动（无需 Docker）

需要 **Node.js 20.19+**。默认使用嵌入式 PostgreSQL 17 与 `mock` 规则降级模式，无 API Key 也可完整体验。

```bash
npm install
cp .env.example .env

# 终端 1：启动本地内置 PostgreSQL 17（数据保存在 .local-pg/）
npm run db:local

# 终端 2：执行迁移、写入双场景种子数据并启动应用
npx prisma migrate deploy
npm run db:seed && npm run db:seed:rental
npm run dev
```

- **房产看房与按天租房（旗舰场景）：** `http://localhost:3000/rental`（支持 `?mode=buy` / `?mode=rent` / `?p=provider-yintan-haian`）
- **理发预约（参考场景）：** `http://localhost:3000/`
- **可选 — 终端 3（模拟每分钟定时任务）：** `npm run cron:local`

### 验证、测试与离线评测

```bash
LLM_MODE=mock npm test      # 依次运行全部 14 套自动化测试（与 CI 一致）
npm run eval:rental         # 房产场景离线评测集
npm run typecheck && npm run lint
```

---

## 深度文档导航

所有详尽的架构设计、评估报告、商业化套餐及运维清单均已收口至 [`docs/`](docs/)：

| 文档 | 定位 |
| :--- | :--- |
| [docs/AGENT_ARCHITECTURE_ASSESSMENT.md](docs/AGENT_ARCHITECTURE_ASSESSMENT.md) | **单体 Agent 技术架构核验与 12 维工程质量评分报告**（`main` 7.2 → **8.8 / 10**） |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | 完整技术架构深潜（分层、数据模型、Agent v2、RAG、双 GiST 并发、安全与部署） |
| [docs/RENTAL_VIEWING_AND_TURN_GUARD.md](docs/RENTAL_VIEWING_AND_TURN_GUARD.md) | 看房时段统一网格、图文一致性护栏与完整工具摘要 |
| [docs/NOTIFICATION_DESIGN.md](docs/NOTIFICATION_DESIGN.md) | 异步多通道消息通知设计与业务触发说明 |
| [docs/REPORTS_METRICS.md](docs/REPORTS_METRICS.md) | 商户基础报表与 AI 问数指标字典 |
| [docs/PRE_LAUNCH_ASSESSMENT.md](docs/PRE_LAUNCH_ASSESSMENT.md) | 租售场景上线前全面评估报告 |
| [docs/v0/ENGINEERING_SCORECARD.md](docs/v0/ENGINEERING_SCORECARD.md) | 收费上线基准工程评分卡与待办清单 |
| [docs/v0/ENGINEERING_PLAN_AND_QUOTA.md](docs/v0/ENGINEERING_PLAN_AND_QUOTA.md) | 商户三档年费套餐、额度口径与运维 SQL |
| [docs/v0/ENGINEERING_VIDEO_CDN_GUARDRAILS.md](docs/v0/ENGINEERING_VIDEO_CDN_GUARDRAILS.md) | 阿里云 OSS/CDN 视频流量护栏与本地 Demo 视频配置 |
| [docs/EVALUATION_CROSSCHECK.md](docs/EVALUATION_CROSSCHECK.md) | 既有技术评价核对、风险查漏与演进建议 |
| [docs/BUSINESS_VALUE_PITCH.md](docs/BUSINESS_VALUE_PITCH.md) | 业务价值与三档年费套餐卖点 |
| [docs/ROADMAP_2027_Q1.md](docs/ROADMAP_2027_Q1.md) | 2027 Q1 行动路线图与产品准备度评估 |

---

## 关于作者

**江南（Nan Jiang）** — 资深全栈架构师 / AI 解决方案架构师（FDE），20 余年企业级系统交付经验（服务过 **BASF、Molex、GM、Tesla、ADP**）。

- **欢迎交流：** 外企/远程资深全栈架构师、AI 解决方案架构师（FDE）、技术顾问 / 合同项目合作，以及垂直行业 AI 预约客服落地咨询
- **联系方式：** `13120982176@163.com` · 电话/微信：`13120982176` · GitHub：`@StevenJiang2015`
