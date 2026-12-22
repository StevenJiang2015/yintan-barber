# 工程评分对比：收费上线基准（初始 → 一期护栏 → 当前版本）

> 评估基准：向付费小微商家正式收费上线的生产就绪度（安全 / 成本护栏 / 可观测 / 运维权重最高）。
> 演进基线：
> - **初始基线**：提交 `52df705`（2026-12-20，37 用例）
> - **一期护栏（A–E）**：提交 `f1ec436`（2026-12-20，7 套件 50 用例，实施说明见 [ENGINEERING_PLAN_AND_QUOTA.md](./ENGINEERING_PLAN_AND_QUOTA.md)）
> - **当前版本**：提交 `e524dd6`（2026-12-22，完成分层 AI 配额与公开接口限流、顶部套餐用量条、顾问管理与上限强校验、100MB/3 分钟 AI 视频录房与脱敏口播检索，详见 [PRE_LAUNCH_ASSESSMENT.md](../PRE_LAUNCH_ASSESSMENT.md)）
>
> 验证：`npm run typecheck`、`npm run lint`（0 错误）、`npm run build`（35 静态页 + 全量 API 路由构建通过）、10 个测试套件共 **69 条用例**全部通过。

---

## 1. 综合评分对比

| # | 维度 | 权重 | 初始 (`52df705`) | 一期 (`f1ec436`) | **当前 (`e524dd6`)** | 较一期变化 | 主要依据（截至当前版本） |
|---|---|:-:|:-:|:-:|:-:|:-:|---|
| 1 | 架构分层与插件化 | 10% | 8.5 | 8.6 | **8.8** | +0.2 | `core/media.ts`（OSS PostPolicy/GET 签名）与 `core/llm/media-ai.ts`（ASR/VLM）完全无场景耦合；ESLint 跨层边界 0 报错；`MISSING_FIELD_LABELS` 下沉客户端安全契约 `cards.ts` |
| 2 | AI Agent 工程 | 10% | 8.5 | 8.6 | **9.0** | +0.4 | 打通「视频上传 → `paraformer-v2` ASR / `qwen-vl-plus` VLM → `qwen-plus` 抽取 → 脱敏 `PropertyMedia.transcript` 检索 → `视频口播提及「…」` 透出」全链路；叠加 V5a 事实账本与卡片一致性纠偏双护栏 |
| 3 | 数据模型与并发可靠性 | 10% | 8.5 | 8.7 | **8.9** | +0.2 | `RentalListingDraft` 状态机 + `FOR UPDATE` 幂等发布 + 共用事务内核 `upsertRentalBundleTx`；顾问新增/重新启用与房源重新上架均加 `lockEntitlement` 行锁防并发超额 |
| 4 | 多租户隔离与商业化能力 | 15% | 5.0 | 7.2 | **8.2** | +1.0 | 落地顶部「套餐与用量条」、顾问管理 Tab（`OWNER` 权限 + `staff` 上限强校验 + 一键生成员工绑定链接）、「我的房源」重新上架强校验 `activeProperties` 上限。**扣分**：开通/续费仍为手工 SQL |
| 5 | 安全与防滥用 | 15% | 6.0 | 7.4 | **8.2** | +0.8 | 新增分层 AI 日配额（单用户 30 → 单 IP 120 → 全局 2000 + 聚合对比 500，拒绝自动回退防互刷）；补齐 `bootstrap` / `session` / `styles` 限流；口播入库自动剔除价格/电话且不下发前端卡片。**扣分**：微信 AES 尚未真号联调；内容安全审核仍为长度占位 |
| 6 | 成本护栏 | 15% | 4.0 | 7.5 | **8.0** | +0.5 | 对比摘要配额前置至 RAG Embedding 之前（先查商户再扣用户）；`quick` / `refine_discover` / `fallback` 与 `rerankProperties` 全面透传 `skipEmbed` 零付费 Embedding；`maybeRefreshSummary` 仅限真实 LLM 轮次。**扣分**：阿里云 OSS/CDN 控制台封顶尚未实操执行；CDN 流量仍为估算，商户级离线日志聚合留待下阶段 |
| 7 | 可观测与运维 | 10% | 5.5 | 6.5 | **6.8** | +0.3 | 新增草稿 `costMicroCny` / `extractMs` 成本耗时落库与企微就绪通知；保留 `AgentTrace`、到期提醒与每日对账告警。**扣分**：仍无备份恢复演练、监控大盘与 nginx `limit_req` |
| 8 | 测试与代码质量 | 10% | 7.0 | 7.8 | **8.1** | +0.3 | 10 套件 **69 条用例**全绿（新增 `merchant-ingest.test.ts` 6 条：OSS 签名、规则抽取与关键帧、套餐概览、顾问上限与 `LAPSED`、视频录房全链路、口播脱敏检索与 `skipEmbed`）。**扣分**：路由级与浏览器播放 E2E 测试留待下阶段 |
| 9 | 收费上线功能完备度 | 5% | 6.0 | 6.2 | **8.8** | +2.6 | 补齐商户端 4 Tab 移动闭环（订单 / 房源+10 秒视频录房 / 锁档 / 顾问）+ 顶部套餐用量条 + 离线冷启动批量 CLI `scripts/rental-video-import.ts` |
| | **加权总分** | | **6.4** | **7.6** | **8.3** | **+0.7** | **达到「公开演示 + 签约首批付费种子商户」的成熟门槛，前提是先完成 §3 的云端运维配置** |

```mermaid
xychart-beta
  title "各维度得分演进：初始 vs 一期护栏 vs 当前版本"
  x-axis ["架构", "Agent", "并发", "多租户", "安全", "成本", "运维", "测试", "功能"]
  y-axis "分" 0 --> 10
  bar [8.5, 8.5, 8.5, 5.0, 6.0, 4.0, 5.5, 7.0, 6.0]
  bar [8.6, 8.6, 8.7, 7.2, 7.4, 7.5, 6.5, 7.8, 6.2]
  bar [8.8, 9.0, 8.9, 8.2, 8.2, 8.0, 6.8, 8.1, 8.8]
```

---

## 2. 问题清单处置对照

| 级别 | 问题 | 初始状态 | 当前版本 (`e524dd6`) | 状态 |
|---|---|---|---|:-:|
| P0 | 视频永久公开直链、无计量无封顶 | `videoUrl()` 直拼 CDN 域名 | 按次签发短时效签名 + 月桶计量 + 日封顶（待控制台配置） | ✅ 代码 / ⏳ 运维 |
| P0 | 外链视频绕过全部管控 | `hlsUrl` / `storageKey` 允许任意 http(s) | 非 DEMO 强制 `providers/{id}/videos/` 前缀、禁 `hlsUrl`；直传视频同样落此私有前缀，封面落 `posters/` | ✅ |
| P0 | 无套餐 / 到期 / 在架与顾问上限 | `Provider` 仅有 `status` | 三档套餐 + 7 天宽限 + 导入/草稿上架/重新上架/顾问新增与启用均事务行锁强校验 + 顶部套餐用量条 | ✅ |
| P1 | 客户端 IP 可伪造 | 取 `X-Forwarded-For` 首段（9 处） | 统一 `clientIp()` 只读 `X-Real-IP`，nginx 覆盖设置 | ✅ |
| P1 | 匿名会话换号绕过 AI 日配额与旁路调用 | `/api/session` 无限流；仅单用户日配额 | 匿名建号 20/IP/h + 分层 AI 日配额（用户 30 / IP 120 / 全局 2000 + 商户/聚合对比上限）+ 降级/快捷路径全面 `skipEmbed` + 摘要仅限真实 LLM 轮次 | ✅ |
| P1 | 公开房源与会话接口无限流 | 无 | `listings` / `bootstrap` / `session` / `styles` 均已补齐每 IP 60/min（`bootstrap`/`session` 另加每用户 30/min） | ✅ |
| P1 | 微信回调仅明文模式 | 注释提示上线前补 AES | AES 安全模式，配置密钥后拒收明文 | ✅ 代码 / ⏳ 联调 |
| P2 | 视频口播录房与检索闭环缺失 | 仅下游支持手工 `aiSummary` | 全链路落地：100MB/3 分钟直传 → ASR/VLM 兜底 → 10 秒红黄框核对上架 → 脱敏 `transcript` 检索与 `视频口播提及「…」` 透出 + 离线批量 CLI | ✅ 代码 / ⏳ 真云联调 |
| P2 | 无 CI | 无 `.github/` | `ci.yml`：迁移 + seed + typecheck + lint + 全部测试 | ✅ 待首次运行 |
| P2 | 无备份 / 告警 / 演练 | 无 | 对账告警、到期提醒、草稿就绪通知已加；备份与监控大盘未做 | ⚠️ 部分 |
| P2 | `QuotaCounter.count` 为 Int | 字节计量会溢出 | 改用 MB 为单位（月 2 亿 MB 上限） | ✅ |

---

## 3. 上线前仍需完成（决定能否在生产真正兑现 8.3 分）

1. **阿里云 OSS / CDN 护栏配置**（见 [ENGINEERING_VIDEO_CDN_GUARDRAILS.md](./ENGINEERING_VIDEO_CDN_GUARDRAILS.md)）：视频 Bucket 私有读 + 封面/图片公读（或 Policy 放行 `providers/*/posters/*`）+ CORS 域名白名单 + RAM 最小权限子账号 + CDN A 型鉴权 + Referer + 单 IP 限频 + **日 200GB 硬封顶与 120GB 预警**；未执行前成本护栏实际仅靠应用层。
2. **百炼与短信/微信生产配置**：配置百炼控制台日/月消费告警与预算上限；配置生产环境变量 `OSS_*`、`MEDIA_BASE_URL`、`MEDIA_CDN_AUTH_KEY`、`MEDIA_CDN_AUTH_TTL`、`OPS_WECOM_WEBHOOK`、`WECHAT_AES_KEY`，并设 `DEMO_MODE=false`、`LLM_MODE=dashscope`。
3. **部署拓扑核验**：优先采用 `docker-compose.yml`（ECS + nginx + 每分钟 cron 容器，稳定承接 90 秒 ASR 轮询）；若 ECS 前有 SLB，务必配 nginx `realip` 并考虑在 nginx 层增加基础 `limit_req`。
4. **真云全链路验收**：推送后确认 GitHub Actions 通过；用微信真机走通「传 1 条带口播视频 → 10 秒核对上架 → C 端搜口播细节词 → 点播验签播放（无签名 403 / 过期 403 / 超额降级）→ 约微信视频带看」。

---

## 4. 下一阶段改进（仅保留尚未实施项，按收益排序）

| 事项 | 预计提升 |
|---|---|
| CDN 离线日志按 `providers/{id}/` 聚合真实流量，替代估算，支持精确超额结算 | 成本护栏 +0.6 |
| 路由级 API 测试 + 视频播放/降级流程的浏览器端到端（E2E）测试 | 测试 +0.7 |
| 运营后台开通/续费/加购额度（替代手工 SQL） | 多租户 +0.5 |
| 接入阿里云文本内容安全审核（替换 `core/adapters/moderation.ts` 长度占位） | 安全 +0.4 |
| 备份恢复演练文档、监控大盘与告警（RDS、CDN、`/api/health`）+ nginx `limit_req` | 运维 +1.2 |

预估完成 §3 与 §4 后总分可到 **8.8–9.0**。
