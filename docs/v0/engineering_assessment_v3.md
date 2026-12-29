# 技术架构、设计与工程质量综合评估报告（v3）

> **评估基线**：分支 `feature/booking-v1`，最新提交 `52df705`（全仓库代码量约 **19,329 行** TS/TSX/MJS，仅存 **2 处**显式 `TODO`）  
> **评估视角**：**10–50 家小微付费门店商业上线就绪度** × **Agentic 原生应用工程深度复盘**（严苛生产标准）  
> **评估范围**：主评 `src/core` 通用底座 + `src/scenes/rental` 主力商业场景 + `deploy/` 与运维脚本；`src/scenes/haircut` 作为插件解耦与遗留债对照项  
> **综合得分**：**8.7 / 10**（纯工程与 Agent 架构水准 **9.0 / 10**；计入商业上线外部合规与自助录房缺口后加权 **8.7 / 10**）

---

## 一、总评与 10 维度打分总览

**一句话定性**：  
这是一套**远超普通独立开发者与创业 MVP 水准的准生产级 Agentic 平台**——架构分层、并发防撞、多租户隔离、防幻觉护栏与成本控制均达到中大厂核心业务团队的高水准；**当前真正卡住“10–50 家门店规模化上线”的已不再是底层架构，而是 3 个外部生产集成项（阿里云短信实接、内容安全实接、正式服务号模板映射）与 1 个高频运营效率项（Phase 3 视频/文案自助录房）**。

```mermaid
xychart-beta
    title "10 维度工程质量评估得分（满分 10 分，基线 52df705）"
    x-axis ["架构扩展", "Agent运行时", "RAG检索", "并发安全", "微信企微", "前端H5", "测试评测", "可观测运维", "外部合规商业", "代码卫生"]
    y-axis "得分" 0 --> 10
    bar [9.2, 9.3, 8.8, 9.3, 8.7, 8.3, 8.6, 8.2, 6.8, 8.0]
```

| 维度 | 得分 | 权重 | 核心结论（一句话） |
|---|---:|---:|---|
| **D1. 平台架构与插件化扩展性** | **9.2** | 12% | `core / scenes / components / app` 四层边界由 ESLint 强约束，跨场景扩展模式已实战验证 |
| **D2. Agentic 运行时、防幻觉与控本** | **9.3** | 14% | 25s 总时限 + 提前软收尾 + 双档路由 + V5a 核账 + 0-Token 快车道，实战克制且极省钱 |
| **D3. RAG 知识治理与混合检索** | **8.8** | 10% | 元数据强过滤 + RRF 混合 + 0.22 门控 + 空向量自动补算已齐；千级以上需切 `pgvector` |
| **D4. 交易并发安全、数据与多租户隔离** | **9.3** | 14% | 双 `FOR UPDATE` + 双 GIST 防撞 + Prisma 7 `23P01` 递归解包 + 私域硬隔离 + 审计日志 |
| **D5. 渠道生态闭环（服务号 + 企微）** | **8.7** | 10% | 统一服务号永久带参码 + 企微群秒级推送 + 操作者区分通知已通；缺正式号模板映射与 AES 解密 |
| **D6. 前端体验与微信 H5 适配** | **8.3** | 8% | 买卖优先默认态 + 向右无缝轮播 + 单实例视频弹窗 + 拦截弹层；缺微信真机回归与房产 UI 单测 |
| **D7. 测试体系与离线评测（Eval）** | **8.6** | 10% | 单元测试 + 真库并发 + 36 条黄金评测集覆盖严密；缺真实在线 LLM 评测基线与自动化 CI |
| **D8. 可观测性、运维与部署就绪度** | **8.2** | 8% | `AgentTrace` + `AuditLog` + `NotifyLog` + Docker/Nginx/Cron 齐全；缺可视化报表与归档策略 |
| **D9. 外部合规与商业化基础设施** | **6.8** | 8% | **当前主要扣分项**：阿里云短信与内容安全仍为占位 TODO；商户自助录房（Phase 3）尚未编码 |
| **D10. 代码可维护性与工程卫生** | **8.0** | 6% | 全库仅 2 处 TODO、零 `any` 泛滥；但 3 个核心文件超 600 行，且无 GitHub Actions CI |
| **加权综合得分** | **8.7** | **100%** | **已具备 1–5 家熟人试点上线条件；补齐 D9 短信/合规后可稳健承接 10–50 家付费门店** |

---

## 二、对比 Phase 2 基线（`604cbfb` → `52df705`）的演进对照

相比此前 [RENTAL_ARCHITECTURE_EVALUATION.md](file:///home/antigravity/StevenJiang2015/yintan-barber/docs/v0/RENTAL_ARCHITECTURE_EVALUATION.md)（`604cbfb`，8.8/10 聚焦 5 维度纯技术视角），最近 7 个提交精准消除了 **5 个真实生产隐患**：

| 演进项（Commit） | 修复前的生产风险 | 修复后的工程收益 |
|---|---|---|
| **看房并发死锁与 `23P01` 解包**<br>(`d3c2746` / `76e9fad`) | 双人同时约同一顾问会触发 PostgreSQL GIST 死锁（`P2034`）或 Prisma 7 嵌套 `23P01` 漏判，返回 500 而非 409；事务内 `Promise.all` 触发 `pg` 并发警告 | 新增 [`collectErrorText`](file:///home/antigravity/StevenJiang2015/yintan-barber/src/core/db.ts#L16-L47) 递归解包 + [`ViewingStaff FOR UPDATE`](file:///home/antigravity/StevenJiang2015/yintan-barber/src/scenes/rental/domain/order.ts#L330-L351) 行锁串行化 + 事务查询串行化，彻底消除 500 与 `pg` 警告 |
| **统一服务号带参二维码 + 企微多通道闭环**<br>(`52df705`) | 房产通知仅写占位 `NotifyLog`；`/api/wechat` 写死理发欢迎语，无法支持“统一服务号一店一码” | 补齐 [`createSceneQrCode`](file:///home/antigravity/StevenJiang2015/yintan-barber/src/core/adapters/wechat.ts#L64-L91)、[`src/scenes/wechat.ts`](file:///home/antigravity/StevenJiang2015/yintan-barber/src/scenes/wechat.ts) 多场景扫码路由、[`notify.ts`](file:///home/antigravity/StevenJiang2015/yintan-barber/src/scenes/rental/domain/notify.ts) 三通道投递（区分客户/商户取消方向）及 `--qr`/`--test-wecom` 一键联调 CLI |
| **RAG 空向量自动补算与 `--force`**<br>(`62d1e06`) | `mock` 模式同步过的知识库切到 `dashscope` 后因 `contentHash` 未变被跳过，线上默默退回纯词法 | [`ingestKnowledgeDoc`](file:///home/antigravity/StevenJiang2015/yintan-barber/src/core/rag/ingest.ts#L38-L125) 自动检测空向量补算 + [`kb-sync.ts`](file:///home/antigravity/StevenJiang2015/yintan-barber/scripts/kb-sync.ts) `--force` 参数 |
| **用户侧买卖优先 + 向右自动轮播**<br>(`f90a4ac`) | 房产轮播静态易被忽略；用户默认看到租房而非高客单买卖看房 | 复用 `marquee-ltr` 无缝向右轮播（悬浮/触摸自动暂停 + 暂停/继续按钮）；全链路默认 `SALE` 优先 |
| **Docker 生产构建修复与测试去硬编码**<br>(`52df705` / `b98d5f8`) | 仓库无 `public/` 导致 `docker build` 失败；`.env` 换模型名导致 `phase0.test.ts` 失败 | [`Dockerfile`](file:///home/antigravity/StevenJiang2015/yintan-barber/Dockerfile#L17) 自动 `mkdir -p public`；单测改为对齐 `resolveModel()` |

---

## 三、10 维度详细评估与代码证据对照

### D1. 平台架构与插件化扩展性 — **9.2 / 10**
- **强项与证据**：
  - [`eslint.config.mjs`](file:///home/antigravity/StevenJiang2015/yintan-barber/eslint.config.mjs) 在静态检查期硬性锁死单向依赖（`src/core` 禁引 `scenes/components/app`、`src/components` 禁引具体场景内部、各场景彼此物理隔离）；
  - 核心契约 [`src/core/scene.ts`](file:///home/antigravity/StevenJiang2015/yintan-barber/src/core/scene.ts) 与注册表 [`src/scenes/index.ts`](file:///home/antigravity/StevenJiang2015/yintan-barber/src/scenes/index.ts) 已稳定承载“轻履约理发”与“重履约房产”两类差异极大的业务；
  - 本轮新增的统一服务号扫码路由被克制地放在聚合出口 [`src/scenes/wechat.ts`](file:///home/antigravity/StevenJiang2015/yintan-barber/src/scenes/wechat.ts)，未破坏 `core/` 纯净度。
- **扣分点（-0.8）**：
  - `src/scenes/haircut` 仍停留在旧的 `Shop` 表模型，尚未桥接到核心 `Provider / ProviderMember`（作为遗留对照无碍房产上线，但若重启理发多店规模化需补齐）；
  - 核心 `capabilities/`（如通用预约/线索能力）尚未抽离，目前仍按“三次法则”留在各自场景内。

---

### D2. Agentic 运行时、防幻觉与成本控制 — **9.3 / 10**
- **强项与证据**：
  - **韧性运行时**：[`src/core/agent/runner.ts`](file:///home/antigravity/StevenJiang2015/yintan-barber/src/core/agent/runner.ts) 具备 `draft` 顺序 → `read` 并发（8s 单工具超时）→ `propose` 顺序调度、25s 总时限 + 剩 ≤8s 提前软收尾 + `AbortSignal` 真中断、流中途中断发射 `reset` 洁净降级；
  - **四重防幻觉**：① [`defineTool`](file:///home/antigravity/StevenJiang2015/yintan-barber/src/core/agent/tool.ts) 编译期零写库；② 硬价格与空档绝不进向量；③ [`verifyTurnFacts`](file:///home/antigravity/StevenJiang2015/yintan-barber/src/core/agent/verify.ts) `<1ms` 事实账本抓金额/折扣矛盾；④ 15 分钟 HMAC 提案令牌；
  - **五层控本**：0-Token 快车道（[`tryRentalFastPath`](file:///home/antigravity/StevenJiang2015/yintan-barber/src/scenes/rental/fallback.ts#L215-L238) + 卡片按钮）+ 静态前缀置顶吃 Prompt Cache（[`buildRentalPromptParts`](file:///home/antigravity/StevenJiang2015/yintan-barber/src/scenes/rental/prompt.ts#L38-L70)）+ 双档路由（`fast/main` 连续 2 次 Zod 错自动升档）+ 8 条/4000 字硬上下文裁剪 + [`checkDailyAiQuota`](file:///home/antigravity/StevenJiang2015/yintan-barber/src/core/quota.ts#L47-L51) 原子日配额静默熔断。
- **扣分点（-0.7）**：
  - 尚未在真实 DashScope 生产流量下跑完 `eval:rental -- --live` 拿到真实首字延迟（TTFT）、缓存命中率与单轮实测成本报告；
  - `MODEL_PRICE_CNY_PER_M`（[`client.ts#L81-L86`](file:///home/antigravity/StevenJiang2015/yintan-barber/src/core/llm/client.ts#L81-L86)）仅覆盖 4 个常见通义前缀，若切 `qwen3.8-flash` 等新模型会回退按 `qwen-plus` 估算成本。

---

### D3. RAG 知识治理与混合检索 — **8.8 / 10**
- **强项与证据**：
  - [`src/core/rag/search.ts`](file:///home/antigravity/StevenJiang2015/yintan-barber/src/core/rag/search.ts) 实现 Metadata 强过滤 + 余弦（0.65）/ 中文 Bigram（0.35）RRF 融合 + 跨文档高频背景词 IDF 降权（`df >= 40%` 降权 0.2）+ `minScore = 0.22` V4a 依据门控；
  - [`src/core/rag/ingest.ts`](file:///home/antigravity/StevenJiang2015/yintan-barber/src/core/rag/ingest.ts) 实现 `contentHash` 幂等增量入库与空向量自动补算；
  - [`discovery.ts`](file:///home/antigravity/StevenJiang2015/yintan-barber/src/scenes/rental/domain/discovery.ts) 漂亮地串联了“共享地理 RAG 圈小区 → SQL 硬过滤 → 柔性松绑 → 房源描述与视频摘要向量重排”。
- **扣分点（-1.2）**：
  - 底层仍为 PostgreSQL `Float[]` 应用层全量扫描（已预留 `ChunkRetriever` 接口）：在 10–50 家门店（千套房源、数百篇知识切片）内 `<10ms` 毫无压力，但扩张至万级房源/多城前必须切 `pgvector` HNSW；
  - 当前 `knowledge/rental/yintan/` 仅 4 篇基础示范文档，上线前需按真实门店咨询高频点扩充小区与二手房交易税费/过户知识库。

---

### D4. 交易并发安全、数据建模与多租户隔离 — **9.3 / 10**
- **强项与证据**：
  - **并发铁壁**：看房单（`ViewingStaff FOR UPDATE` + `property_viewing_no_overlap` GIST）、租房单与线下锁档（`RentalUnit FOR UPDATE` + `property_stay_no_overlap` GIST 左闭右开 `[)` 允许同日退房入住无缝衔接）、状态机（`PropertyOrder FOR UPDATE`）全部落到数据库原子层；
  - **多租户 V0 强隔离**：所有查房/对比/详情 SQL 由服务端闭包强注 `scopeProviderId`，工具入参物理上不暴露 `providerId/userId`；所有商户写操作与显号均走 [`assertProviderAccess`](file:///home/antigravity/StevenJiang2015/yintan-barber/src/core/provider.ts#L90-L122) 校验，越权一律记 [`AuditLog`](file:///home/antigravity/StevenJiang2015/yintan-barber/prisma/schema.prisma#L377-L392) 并抛 403；
  - **时区与日期安全**：PostgreSQL `@db.Date` 统一经 [`parseIsoDateUtc / formatIsoDateUtc`](file:///home/antigravity/StevenJiang2015/yintan-barber/src/scenes/rental/domain/config.ts#L61-L80) 处理，避免 UTC+8 跨日差一天 Bug。
- **扣分点（-0.7）**：
  - 订单闭环目前止步于“无在线支付的意向单”（契合房产中介冷启动 MVP，但若未来做短租线上收定金，需补支付回调幂等与退款状态机）；
  - `AuditLog`、`AgentTrace`、`NotifyLog` 暂无定期清理/冷归档任务（长期跑一年以上表体积会持续增长）。

---

### D5. 渠道生态闭环（统一微信服务号 + 企业微信通知） — **8.7 / 10**
- **强项与证据**：
  - 统一服务号网页静默授权（[`src/proxy.ts`](file:///home/antigravity/StevenJiang2015/yintan-barber/src/proxy.ts) + `/api/auth/wx/*`）+ 永久带参二维码生成（[`createSceneQrCode`](file:///home/antigravity/StevenJiang2015/yintan-barber/src/core/adapters/wechat.ts#L64-L91)）+ `subscribe/SCAN` 自动分发私域 H5 入口；
  - 房产多通道通知（[`notify.ts`](file:///home/antigravity/StevenJiang2015/yintan-barber/src/scenes/rental/domain/notify.ts)）已通过 Outbox `Job` + `after()` 秒级消费 + Cron 兜底重试完整打通企微群机器人、服务号模板与短信，且准确区分“客户取消通知商户”与“商户取消通知客户”；
  - [`rental-merchant-link.ts`](file:///home/antigravity/StevenJiang2015/yintan-barber/scripts/rental-merchant-link.ts) 一条命令覆盖企微绑定、发信测试、顾问零密码绑定与带参码印刷图生成。
- **扣分点（-1.3）**：
  - **正式认证服务号类目模板映射尚未定制**：[`toTemplateData`](file:///home/antigravity/StevenJiang2015/yintan-barber/src/core/adapters/wechat.ts#L114-L120) 目前仅适配测试号 `title/detail/remark`，切 `WECHAT_MODE="prod"` 时必须按公众号后台审核通过的类目模板替换字段名；
  - `/api/wechat` 回调当前为明文模式（测试号可用），正式认证服务号建议补齐安全模式 AES 消息加解密。

---

### D6. 前端体验与微信 H5 适配 — **8.3 / 10**
- **强项与证据**：
  - 严守微信 H5 性能铁律：列表/轮播零 `<video>`，统一走 WebP 缩略图封面 + 全页单实例播放弹窗（[`MediaLightbox.tsx`](file:///home/antigravity/StevenJiang2015/yintan-barber/src/scenes/rental/ui/MediaLightbox.tsx)）；
  - 房产对比卡已升级为向右无缝自动轮播（[`PropertyCards.tsx`](file:///home/antigravity/StevenJiang2015/yintan-barber/src/scenes/rental/ui/PropertyCards.tsx)），悬浮/触摸自动暂停；用户侧全链路默认买卖看房优先；
  - 拦截路由 `@overlay/(.)rental/listings` 实现房源库浮层勾选 2–3 套无刷新回传 AI 对比；HTML 响应头显式设置 `Cache-Control: no-cache`（[`next.config.ts`](file:///home/antigravity/StevenJiang2015/yintan-barber/next.config.ts#L19)）防止微信内置浏览器强缓存旧页面。
- **扣分点（-1.7）**：
  - 尚未在真实 iOS/Android 微信内置浏览器做全链路真机手感走查（尤其针对 55–70 岁中老年客群的字号可读性、视频全屏退出行为与底部安全区）；
  - 房产前端核心交互（`PropertyCards`、`Listings` 勾选对比、`MerchantPanel` 审单/锁档）尚无自动化 UI 组件测试（当前仅理发有 `booking-card.test.tsx`）。

---

### D7. 测试体系与离线评测（Eval） — **8.6 / 10**
- **强项与证据**：
  - 分层测试覆盖完整：`scene.test.ts`（插件契约）→ `agent-loop.test.ts`（12 项运行时边界）→ `phase0.test.ts`（RAG/配额/升档/空向量补算）→ `rental.test.ts`（跨季算价/并发防撞/微信带参码/通知路由）→ `phase2.test.ts`（多商户双态/导入/对比总结）→ `smoke.mjs`（全链路 HTTP 冒烟）；
  - 拥有 **36 条黄金离线评测集**（[`scripts/eval-rental.ts`](file:///home/antigravity/StevenJiang2015/yintan-barber/scripts/eval-rental.ts)，842 行）覆盖意图、RAG、防幻觉、私域隔离与算价。
- **扣分点（-1.4）**：
  - **缺少 GitHub Actions 自动化 CI**（`.github/workflows` 目录不存在），所有测试依赖人工本地执行，合并分支时存在漏跑回归风险；
  - 缺少真实在线模型（`--live`）的多轮对话评测基线存档；
  - 此前发现的 `data/rental-import.example.json` 复用默认种子 ID（`prop-hj-2b-warm`）易污染单测的小隐患尚未改为独立 ID。

---

### D8. 可观测性、运维与部署就绪度 — **8.2 / 10**
- **强项与证据**：
  - 三本核心账本齐全：`AgentTrace`（逐轮耗时/TTFT/Token/缓存命中/微元成本/降级原因）、`AuditLog`（敏感与越权操作）、`NotifyLog`（通知成败）；
  - 容器化生产交付完备：多阶段 [`Dockerfile`](file:///home/antigravity/StevenJiang2015/yintan-barber/Dockerfile)（含独立 `migrator` 镜像与 `HEALTHCHECK`）+ [`docker-compose.yml`](file:///home/antigravity/StevenJiang2015/yintan-barber/docker-compose.yml)（`web + cron + nginx`）+ [`deploy/nginx/default.conf`](file:///home/antigravity/StevenJiang2015/yintan-barber/deploy/nginx/default.conf)（已针对 `/api/chat` 关闭 `proxy_buffering` 保证 SSE/NDJSON 流式不缓冲）。
- **扣分点（-1.8）**：
  - `AgentTrace` 目前只写入数据库，**还没有统计报表脚本或轻量经营周报导出工具**（无法一键给付费中介导出“本周扫码/夜间咨询/热搜小区简报”）；
  - 缺少生产告警（如 `/api/health` 探活告警、Job 连续失败告警、OSS/CDN 单日流量封顶提醒）与数据库定时备份脚本说明。

---

### D9. 外部合规与商业化基础设施 — **6.8 / 10** *(当前最低分，决定能否从 1 家试点放大到 50 家付费)*
- **现状与硬缺口**：
  1. **阿里云短信尚未实接（P0）**：[`src/core/adapters/sms.ts#L25-L32`](file:///home/antigravity/StevenJiang2015/yintan-barber/src/core/adapters/sms.ts#L25-L32) 的 `aliyunSend` 直接抛出未实现异常。生产环境 `SMS_MODE="mock"` 时验证码固定 `123456`，无法真实校验客户手机号，也不能在客户未关注服务号时发短信兜底。
  2. **内容安全审核尚未实接（P0/P1）**：[`src/core/adapters/moderation.ts`](file:///home/antigravity/StevenJiang2015/yintan-barber/src/core/adapters/moderation.ts) 目前仅校验 `text.length > 500`，公网面向陌生流量开放大模型对话前，合规上应接入阿里云文本内容安全（防敏感词与恶意注入）。
  3. **商户房源自助录入尚未编码（P1）**：目前仍依赖 [`scripts/rental-import.ts`](file:///home/antigravity/StevenJiang2015/yintan-barber/scripts/rental-import.ts) 手动导入 JSON（适合 1–3 家熟人代初始化），但推广至 10–50 家门店时需落地 [RENTAL_VIDEO_INGEST_DESIGN.md](file:///home/antigravity/StevenJiang2015/yintan-barber/docs/v0/RENTAL_VIDEO_INGEST_DESIGN.md) 的手机端视频/文案极速录房与一键上下架/改价。
  4. **商业化配额按门店分档尚未硬编码（P2）**：年费 ¥999 / ¥1,999 / ¥2,999 的房源数上限、成员数上限、底部水印开关目前可先靠人工运营与 `Provider.config` 控制，超过 10 家后再在代码层加校验即可。

---

### D10. 代码可维护性与工程卫生 — **8.0 / 10**
- **强项与证据**：
  - 全库 19,329 行代码仅存 **2 处 `TODO`**，无遗留调试垃圾代码，注释清晰且准确反映设计意图（含中文字段说明与业务约束理由）。
- **扣分点（-2.0）**：
  - **存在 4 个偏长核心文件**：`scripts/eval-rental.ts`（842 行）、`MerchantPanel.tsx`（751 行）、`discovery.ts`（631 行）、`tools.ts`（601 行）、`runner.ts`（594 行）。在接入 Phase 3 录房与房源管理 Tab 之前，**必须先拆瘦 `MerchantPanel.tsx`**，否则很快会膨胀突破 1,200 行；
  - 缺少 CI 工作流与自动化代码格式化/提交前检查。

---

## 四、理发场景（`scenes/haircut`）作为对照项的简要说明
- **正面价值**：证明了底座插件化并非纸上谈兵，同一套 `runner / workflow / jobs / tokens / cards` 零侵入同时跑通了两类完全不同的业务，且共享 V5a 防幻觉与 25s 超时收尾红利。
- **遗留债隔离**：理发仍独立维护 `Shop / Stylist / Booking` 表，未迁入 `Provider / ProviderMember`；只要近期商业重心在房产，**完全不需要花时间重构理发**，保持其作为回归基线即可。

---

## 五、面向“10–50 家付费门店商业上线”的 P0 / P1 / P2 整改清单

| 优先级 | 事项 | 对应文件 | 预计工时 | 为什么要做 |
|---|---|---|---|---|
| **P0（1–3 家试点上线前必做）** | 1. 接入真实 DashScope Key 跑 `npm run kb:sync -- --force` + `npm run eval:rental -- --live` | `scripts/kb-sync.ts`<br>`scripts/eval-rental.ts` | 0.5 天 | 确保线上真正进入 `hybrid` 向量模式，拿到真实模型准确率与延迟基线 |
| **P0（对外公网前必做）** | 2. 完成阿里云短信 `aliyunSend` 实接（若资质未下可先在 1–3 家熟人试点期用服务号关注+企微过渡，放开陌生流量前必接） | [`src/core/adapters/sms.ts`](file:///home/antigravity/StevenJiang2015/yintan-barber/src/core/adapters/sms.ts) | 0.5 天 | 消灭 `123456` 固定验证码，保证客户留电真实有效 |
| **P0（认证服务号切 `prod` 前必做）** | 3. 对齐认证服务号类目模板字段映射 + 微信真机（iOS/Android）全流程走查 | [`src/core/adapters/wechat.ts`](file:///home/antigravity/StevenJiang2015/yintan-barber/src/core/adapters/wechat.ts) | 0.5 天 | 防止切正式服务号后模板消息报错及微信真机样式兼容坑 |
| **P1（扩至 5–20 家门店必做）** | 4. 按设计文档落地 **Phase 3 视频/文案极速录房 + 我的房源一键改价/上下架**（实施前先拆分 `MerchantPanel.tsx`） | [RENTAL_VIDEO_INGEST_DESIGN.md](file:///home/antigravity/StevenJiang2015/yintan-barber/docs/v0/RENTAL_VIDEO_INGEST_DESIGN.md) | 3–4 天 | 扫街 3 分钟现场帮老板上架 3 套房的签单利器，降低你的人工代维成本 |
| **P1（公网防风险必做）** | 5. 接入阿里云文本内容安全审核 + 补齐 GitHub Actions CI（自动跑 `typecheck + lint + test + eval`） | [`src/core/adapters/moderation.ts`](file:///home/antigravity/StevenJiang2015/yintan-barber/src/core/adapters/moderation.ts)<br>`.github/workflows/ci.yml` | 1 天 | 公网合规底线 + 每次提交自动防回归 |
| **P2（10–50 家续费增长）** | 6. 写一个基于 `AgentTrace + PropertyOrder` 的《门店周报/月报导出脚本》+ 拆分 `discovery.ts` + 修正示例导入 JSON ID | `scripts/`<br>`data/rental-import.example.json` | 1 天 | 直接支撑 ¥1,999/¥2,999 档位续费价值，同时消除单测数据污染隐患 |
