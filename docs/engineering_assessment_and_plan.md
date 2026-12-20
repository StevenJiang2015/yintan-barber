# yintan-barber 工程评估（收费上线基准）+ 套餐配额 & 视频流量护栏实施方案

> 评估基准（已确认）：**向付费小微商家正式收费上线的生产就绪度**，安全 / 成本护栏 / 可观测 / 运维权重最高。
> 实测（2026-12-20）：`typecheck` / `lint` / `test:scene` / `test:agent` / `test:ui` / `test:phase0` / `test:rental` / `test:phase2` **8 项全部通过**（37 个测试用例 + 36 例离线 Eval 脚本）。

---

## 一、综合评分

| # | 维度 | 权重 | 得分 | 一句话判断 |
|---|---|:-:|:-:|---|
| 1 | 架构分层与插件化 | 10% | **8.5** | `app → scenes → core` 单向依赖 + ESLint 强制，插件契约清晰 |
| 2 | AI Agent 工程 | 10% | **8.5** | `read/propose` 工具边界、0-Token 快车道、输出核验、超时降级规则引擎 |
| 3 | 数据模型与并发可靠性 | 10% | **8.5** | 双 `tstzrange` GIST 防撞、`FOR UPDATE` 行锁、`SKIP LOCKED` 队列、23P01→409 |
| 4 | 多租户隔离与商业化能力 | 15% | **5.0** | 数据隔离到位（`providerId` + `assertProviderAccess` + AuditLog），但**零套餐/配额/到期概念** |
| 5 | 安全与防滥用 | 15% | **6.0** | 签名令牌、Cookie、越权审计良好；但存在 IP 可伪造、匿名会话刷配额等缺口 |
| 6 | 成本护栏 | 15% | **4.0** | AI 有单用户日配额；**视频为永久公开直链，无签名/计量/封顶**，外链可绕过 |
| 7 | 可观测与运维 | 10% | **5.5** | 有 `AgentTrace`、`/api/health`、AuditLog；无 CI、无告警、无备份/恢复演练文档 |
| 8 | 测试与代码质量 | 10% | **7.0** | 全绿、领域边界有单测；缺 CI 门禁与租户配额/计费类测试 |
| 9 | 收费上线功能完备度 | 5% | **6.0** | 视频录房上游（OSS 直传/ASR/草稿）尚未落地，冷启动仍靠 CLI 导入 |
| | **加权总分** | | **6.4 / 10** | **底座质量 8.5 分，商业化护栏 4–5 分 —— 当前适合种子试用，不适合直接收费** |

```mermaid
xychart-beta
  title "各维度得分（收费上线基准）"
  x-axis ["架构", "Agent", "并发", "多租户", "安全", "成本", "运维", "测试", "功能"]
  y-axis "分" 0 --> 10
  bar [8.5, 8.5, 8.5, 5.0, 6.0, 4.0, 5.5, 7.0, 6.0]
```

---

## 二、关键风险清单（按收费上线阻断级排序）

| 级别 | 风险 | 证据 | 处置 |
|---|---|---|---|
| 🔴 P0 | 视频永久公开直链，流量无上限 | [media.ts](file:///Users/stevenjiang2020/Projects/yintan-barber/src/core/media.ts#L42-L49) `videoUrl()` 直接拼 `MEDIA_BASE_URL/key` | 第四节三层护栏 |
| 🔴 P0 | 外链视频绕过一切管控 | [import.ts](file:///Users/stevenjiang2020/Projects/yintan-barber/src/scenes/rental/domain/import.ts#L22) 允许任意 `hlsUrl`；`videoUrl()` 对 `http(s)` 原样返回 | 生产禁外链，强制 `providers/{id}/` 前缀 |
| 🔴 P0 | 无套餐/到期/在架上限 | `Provider` 仅有 `status` + `config Json` | 第三节 schema 改造 |
| 🟠 P1 | 客户端 IP 可伪造 | nginx 用 `$proxy_add_x_forwarded_for`（追加），[sms/send](file:///Users/stevenjiang2020/Projects/yintan-barber/src/app/api/sms/send/route.ts#L12) 取 `split(",")[0]` = 客户端自填值 | nginx 设 `X-Real-IP $remote_addr`，统一 `clientIp()` 读它 |
| 🟠 P1 | 匿名会话可无限创建 → 绕过单用户 AI 日配额 / 聊天限流 | `/api/session` 无限流；配额 key 只含 `userId` | 会话创建按 IP 限流 + AI 配额增加按商户/IP 维度 |
| 🟠 P1 | 公开房源接口无限流 | [listings/route.ts](file:///Users/stevenjiang2020/Projects/yintan-barber/src/app/api/rental/listings/route.ts) | 按 IP 限流 |
| 🟡 P2 | 无 CI、无告警、无备份演练 | 无 `.github/`；cron 为 `curl` 死循环 | GitHub Actions + 云监控 + RDS 备份策略文档 |
| 🟡 P2 | `QuotaCounter.count` 为 `Int` | 用于字节计量会溢出 | 计量单位用 MB（月 2 亿 MB 上限足够） |

---

## 三、多租户套餐配额：最小改动落地

### 3.1 Schema diff（一次迁移）

```prisma
enum ProviderPlan {
  BASIC     // ¥999/年
  STANDARD  // ¥1,999/年
  TEAM      // ¥3,999/年
}

model Provider {
  // ...现有字段不变
  plan          ProviderPlan @default(BASIC)
  planExpiresAt DateTime?    @db.Timestamptz(3)   // null = 试用/内部商户，按 BASIC 额度
  planOverrides Json         @default("{}")       // 加购/赠送：{ "activeProperties": 30, "videoMbMonth": 40960 }

  @@index([planExpiresAt])
}
```

### 3.2 `src/core/plan.ts`（套餐常量 + 权益计算，场景无关）

```ts
// 已确认（2026-12-20）：在架房源 = active 房源，下架不占额
export const PLAN_LIMITS = {
  BASIC:    { priceYuan: 999,  staff: 2,  activeProperties: 30,  videoMbMonth: 20_480,  aiCompareDay: 200 },
  STANDARD: { priceYuan: 1999, staff: 5,  activeProperties: 100, videoMbMonth: 61_440,  aiCompareDay: 600 },
  TEAM:     { priceYuan: 3999, staff: 10, activeProperties: 250, videoMbMonth: 204_800, aiCompareDay: 1500 },
} as const;  // 数值即定价策略，改档位只改这里

export type EntitlementState = "ACTIVE" | "GRACE" | "LAPSED";
export const GRACE_DAYS = 7;

export function resolveEntitlement(p: { plan; planExpiresAt; planOverrides; status }):
  { state: EntitlementState; limits: Limits; daysLeft: number | null }
```

### 3.3 拦截点（只拦「新增」，不删存量）

| 动作 | 拦截位置 | ACTIVE / GRACE | LAPSED |
|---|---|---|---|
| 上架/导入房源 | `importRentalBundle` 事务内：`SELECT ... FROM "Provider" WHERE id=$1 FOR UPDATE` 后 `count(active)` | 超上限 → 409 `plan_limit` | 拒绝 |
| 新增带看顾问 | `ViewingStaff` 创建事务内同上 | 超上限 → 409 | 拒绝 |
| 视频播放签发 | `/api/rental/media/[id]/play` | 计量扣月桶 | 降级封面 + 预约视频带看 |
| AI 对比摘要 | `compare-summary.ts` 已有 `checkDailyAiQuota`，追加商户维度桶 | 计量 | 走确定性对比表（0-Token） |
| 已有订单/审批/房源封面 | 不拦截 | ✅ | ✅（不丢单） |

> 在 `Provider` 行上加锁再计数，可避免两个并发导入同时通过 `count < limit` 的竞态，与现有 `ViewingStaff FOR UPDATE` 手法一致。

### 3.4 到期巡检（挂 `/api/cron/tick`，每日一次）
- `planExpiresAt` 在 7/3/1 天内 → 企微 webhook（`Provider.wecomWebhook` 已有）+ 模板消息提醒续费；
- 进入 GRACE / LAPSED → 写 `AuditLog`，商户工作台顶部横幅提示。

---

## 四、视频 CDN 流量失控：三层护栏

```mermaid
sequenceDiagram
  participant U as 微信 H5 用户
  participant API as /api/rental/media/[id]/play
  participant Q as QuotaCounter
  participant CDN as 阿里云 CDN（URL 鉴权 + Referer + 用量封顶）
  participant OSS as OSS 私有 Bucket
  U->>API: 点击播放（携带会话）
  API->>API: 校验 media=APPROVED/VIDEO、property.active、商户 Entitlement
  API->>Q: 防刷 rl:vplay:{ip}、去重 vdedup:{userId}:{mediaId}（2h）
  API->>Q: 首次播放 → 扣 video:mb:{yyyyMM}:{providerId} += 估算 MB
  alt 额度内
    API-->>U: { url: 短时效签名 URL, expiresAt }
    U->>CDN: GET 签名 URL
    CDN->>OSS: 私有回源（回源授权）
  else 超额 / LAPSED
    API-->>U: { fallback: "quota_exceeded" }（封面 + 预约视频带看）
  end
```

### 4.1 第一层：应用侧按次签发 + 按商户计量
- **新接口** `GET /api/rental/media/[id]/play`（Route Handler 极薄，逻辑放 `scenes/rental/domain/media-play.ts`）。
- **签名**：`core/media.ts` 新增 `signedVideoUrl(key, ttlSec)`，实现阿里云 CDN **A 型鉴权**（`auth_key={timestamp}-{rand}-0-{md5(URI-timestamp-rand-0-PrivateKey)}`），控制台有效时长设短，TTL 取 `clamp(durationSec × 3, 10min, 2h)`。私钥走 `env`（`MEDIA_CDN_AUTH_KEY`）。
- **估算口径**：`MB = ceil(durationSec × 上传码率上限 / 8)`；上传端限制 ≤ 2 分钟 / ≤ 50MB（≈3.3 Mbps 上限），无 `durationSec` 时按 50MB 计。
- **去重**：`consumeQuota("vdedup:{userId}:{mediaId}", 1, 2h)` 返回 `count === 1` 才扣费，重复拖动/重开不重复扣。
- **`consumeQuota` 小改**：新增 `amount` 参数（默认 1），SQL 中 `+ 1` 改为 `+ ${amount}`，向后兼容。
- **月桶 key**：`video:mb:{yyyyMM(上海)}:{providerId}`，TTL 至下月初 + 3 天，便于对账。
- **防刷**：`rl:vplay:ip:{clientIp}` 每分钟 30 次、`rl:vplay:user:{userId}` 每分钟 10 次。

### 4.2 第二层：存储与 CDN 配置（阿里云控制台清单）

| 配置项 | 设置 | 作用 |
|---|---|---|
| OSS Bucket ACL | 视频前缀 `providers/*/videos/` **私有读**；封面/图片 `providers/*/posters/` 公共读（或独立 Bucket） | 直链 OSS 无法盗刷；封面仍可走 `x-oss-process` 缩放 |
| CDN 回源 | 开启「私有 Bucket 回源授权」 | CDN 能取私有视频 |
| CDN URL 鉴权 | A 型，主/备 Key 双轮换 | 签名过期即失效 |
| Referer 防盗链 | 白名单 `*.你的域名`；**允许空 Referer**（微信 X5 播放器常不带 Referer，签名才是主防线） | 挡外站嵌入 |
| IP 访问限频 | 单 IP 每秒 ≤ 20 请求 | 挡脚本刷量 |
| **用量封顶** | **日流量封顶 200GB**，触发后下线加速域名 | **全局熔断，最坏单日损失约 ¥48** |
| 费用中心 / 云监控 | **120GB/日** 流量预警短信（人工提前介入）+ 购买 CDN 下行流量包 | 单价从 ¥0.24/GB 起再降 |

> 用量封顶触发后，播放接口探测到 CDN 不可用时同样返回 `fallback`，前端已有「演示环境暂未接入视频 CDN 流 → 预约视频带看」降级 UI，可直接复用文案改造。

### 4.3 第三层：入口收敛（消除绕过路径）
- `import.ts`：`VIDEO` 类型在非 `DEMO_MODE` 下必须匹配 `^providers/{providerId}/videos/`，`hlsUrl` 同规则，否则 Zod 报错。
- `domain/media.ts` 第 25 行：卡片载荷中视频 `url` 置为 `null`，仅保留 `id / posterUrl / durationSec`，播放时再调 play 接口取签名 URL（视频地址不再进入对话历史 / Message JSON，不会被复制传播）。
- `MediaLightbox.tsx`：打开视频时 `fetch play` → 拿 URL 赋给 `<video src>`；`fallback` 时渲染封面 + 「预约视频带看」按钮。
- seed 演示 key 从 `rental/demo/` 迁移到 `providers/{demoProviderId}/videos/`。

### 4.4 T+1 对账（分两期，说明真实约束）
- **一期**：阿里云 CDN 用量 API 只能**按域名**查询，无法按路径拆分。每日 cron 拉取前一日域名总流量，与 `Σ 各商户估算 MB` 比较，偏差 > 30% 告警（企微 webhook）。
- **二期**：开启 CDN 离线日志（按小时投递），Job 解析日志按 `providers/{id}/` 前缀聚合真实字节，回写校准表，用于加购/超额结算。

---

## 五、安全修复（顺带，P1）

1. nginx：两个 `location` 增加 `proxy_set_header X-Real-IP $remote_addr;`；新增 `core/http.ts` `clientIp(req)` 只读 `X-Real-IP`，替换所有 `x-forwarded-for` 取值。
2. `/api/session`：匿名会话创建按 IP 限流（如 20 次/小时）。
3. `/api/rental/listings`：按 IP 限流（如 60 次/分钟）。
4. AI 配额增加商户维度桶 `ai:day:{day}:{sceneId}:p:{providerId}`（私域态下），防止换号刷商户成本。

---

## 六、测试与验收

| 测试 | 覆盖点 |
|---|---|
| `plan.test.ts` | `resolveEntitlement` 的 ACTIVE/GRACE/LAPSED 边界、overrides 合并 |
| 导入上限 | 并发 2 个导入各 +1 套至上限，仅 1 个成功（行锁验证） |
| play 接口 | 去重不重复扣费；超额返回 `fallback`；LAPSED 返回 `fallback`；非 APPROVED/下架房源 404；跨商户无关 |
| 签名 | 固定时间/随机数下 A 型签名与阿里云文档样例一致 |
| 外链拦截 | 非 DEMO 模式导入外链视频被拒 |
| `clientIp` | 伪造 `X-Forwarded-For` 不影响限流 key |
| CI | GitHub Actions 跑 `typecheck + lint + 全部 test:*` |

---

## 七、落地顺序与工作量

| 阶段 | 内容 | 估时 |
|---|---|:-:|
| **A** | Schema 迁移 + `core/plan.ts` + 房源/顾问上限拦截 + 到期巡检 | 1–1.5 天 |
| **B** | `consumeQuota(amount)` + play 接口 + CDN A 型签名 + 前端按需取 URL + 降级 UI | 1.5–2 天 |
| **C** | 外链收敛 + seed key 迁移 + 安全修复（IP/会话/listings 限流） | 0.5–1 天 |
| **D** | 阿里云 OSS/CDN 控制台配置（私有读、鉴权、Referer、用量封顶、预警） | 0.5 天（运维） |
| **E** | 测试补齐 + GitHub Actions + 一期 T+1 对账 cron | 1 天 |
| | **合计** | **≈ 4.5–6 天** |

完成 A–E 后预估：多租户 5.0→7.5、安全 6.0→7.5、成本护栏 4.0→8.0、运维 5.5→6.5，**加权总分约 6.4 → 7.6**，达到「可向小微商家收费」的门槛。

---

## 七-补、与 12-19 提交（52df705，已在远端）的衔接

| 提交内容 | 对本计划的影响 |
|---|---|
| `scenes/wechat.ts` 带参二维码（`QR_LIMIT_STR_SCENE`）+ 关注/扫码直达商家私域 | 与「宽限逐步降级」一致：LAPSED 商户二维码仍可进入（只看封面/已有订单），`buildWechatAutoReply` 无需改；阶段 A 补一个测试断言 |
| `rental/domain/notify.ts` 多通道通知（企微 webhook + 模板消息 + 短信） | **直接复用**：阶段 A 到期提醒、阶段 E 对账偏差告警都走 `deliver()`，不新建通知通道 |
| 微信 API 调用补 10s 超时 | 已解决，无需动作 |
| `/api/wechat` 回调仍为明文模式（注释写明正式服务号需 AES 安全模式） | **新增 P1**：并入阶段 C，正式服务号上线前补消息加解密 |
| Dockerfile `mkdir -p public` | 已解决，无需动作 |

## 八、已确认决策（2026-12-20）

| 项 | 个人/夫妻版 | 门店标准版 | 团队进阶版 |
|---|---:|---:|---:|
| 年费 | ¥999 | ¥1,999 | **¥3,999** |
| 顾问数 | 2 | 5 | 10 |
| 在架房源 | 30 | 100 | 250 |
| 视频月额度 | 20 GB | 60 GB | **200 GB** |
| 最坏月 CDN 成本 / 占年费 | ¥5 / 6% | ¥15 / 9% | ¥48 / 14% |

- CDN 全局熔断：**200GB/日封顶**；**120GB/日预警**短信。
- 到期：7 天宽限 → 只拦新增，不删存量、不丢单。
- 生产禁外链视频，强制 `providers/{providerId}/videos/` 前缀；DEMO_MODE 例外。
