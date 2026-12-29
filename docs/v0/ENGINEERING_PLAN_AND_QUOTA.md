# 商户年费套餐、额度与视频流量护栏（实施说明）

> 状态：A–E 已落地（2026-12-20）。上线前运维配置见 [VIDEO_CDN_GUARDRAILS.md](./VIDEO_CDN_GUARDRAILS.md)。

> 修复前后的综合评分对比（6.4 → 7.6）与上线前待办：[ENGINEERING_SCORECARD.md](./ENGINEERING_SCORECARD.md)。

## 1. 套餐定价与额度（已确认）

| | BASIC 个人/夫妻版 | STANDARD 门店标准版 | TEAM 团队进阶版 |
|---|---:|---:|---:|
| 年费 | ¥999 | ¥1,999 | ¥3,999 |
| 顾问数 | 2 | 5 | 10 |
| 在架房源（下架不占额） | 30 | 100 | 250 |
| 视频月流量额度 | 20 GB | 60 GB | 200 GB |
| 商户每日 AI 对比次数 | 200 | 600 | 1,500 |

数值唯一来源：[`src/core/plan.ts`](../src/core/plan.ts) 的 `PLAN_LIMITS`；个别加购/赠送写 `Provider.planOverrides`（如 `{"activeProperties": 40}`）。
CDN 全局：日流量封顶 **200 GB**（触发后下线加速域名），**120 GB/日**预警。

到期规则：到期后 **7 天宽限期**全功能 + 提醒；之后（LAPSED）只拦「新增房源 / 新增顾问 / 视频播放 / AI 对比」，**不删存量、不丢订单、封面仍可见**。

## 2. 落地顺序 A → E 与对应改动

| 阶段 | 内容 | 主要文件 |
|---|---|---|
| **A 套餐与额度** | `Provider.plan/planExpiresAt/planOverrides` 迁移；`resolveEntitlement` / `evaluateCapacity` 纯函数；导入事务内锁 Provider 行后校验在架房源；每日到期提醒 | `prisma/migrations/*_provider_plan`、`core/plan.ts`、`core/plan-reminder.ts`、`scenes/rental/domain/import.ts`、`app/api/cron/tick` |
| **B 视频签名播放** | `consumeQuota(amount)` + `refundQuota`；CDN A 型签名；`POST /api/rental/media/[id]/play`（去重 2h、按商户月桶扣估算 MB、超额回退降级）；卡片不再下发视频地址；前端点击后才申请播放，失败降级为封面 + 预约视频带看；商户维度 AI 对比额度 | `core/quota.ts`、`core/media.ts`、`scenes/rental/domain/media-play.ts`、`app/api/rental/media/[id]/play`、`ui/MediaLightbox.tsx`、`domain/compare-summary.ts` |
| **C 入口收敛与安全** | 非 DEMO 禁外链视频，强制 `providers/{id}/videos/` 前缀；`clientIp()` 只信 `X-Real-IP`（nginx 覆盖设置）；匿名会话 20/IP/小时、listings 60/IP/分钟；微信回调 AES 安全模式；seed/示例数据 key 迁移 | `core/http.ts`、`core/session.ts`、`deploy/nginx`、`core/adapters/wechat-crypto.ts`、`app/api/wechat` |
| **D 控制台配置** | OSS 私有读、CDN A 型鉴权、Referer、限频、用量封顶、告警、验收步骤 | [`VIDEO_CDN_GUARDRAILS.md`](./VIDEO_CDN_GUARDRAILS.md) |
| **E 测试 / CI / 对账** | `plan.test.ts`（13 例）；GitHub Actions；每日 CDN 域名总流量与商户估算合计对账告警（一期） | `scripts/plan.test.ts`、`.github/workflows/ci.yml`、`core/video-reconcile.ts`、`core/adapters/aliyun.ts` |

## 3. 新增环境变量

| 变量 | 说明 |
|---|---|
| `MEDIA_CDN_AUTH_KEY` | CDN A 型鉴权主 Key。生产必填；为空时视频降级为封面（DEMO_MODE 返回原始直链） |
| `MEDIA_CDN_AUTH_TTL` | 与控制台鉴权有效时长一致（默认 1800 秒） |
| `VIDEO_MAX_KBPS` | 视频码率上限，用于估算流量（默认 3400） |
| `OPS_WECOM_WEBHOOK` | 运维企微群机器人（对账告警） |
| `WECHAT_AES_KEY` | 正式服务号 EncodingAESKey；配置后回调拒收明文 |

## 4. 运维：开通 / 续费 / 加购

```sql
-- 开通或续费（一年）
UPDATE "Provider" SET plan = 'STANDARD', "planExpiresAt" = NOW() + INTERVAL '365 days' WHERE id = '<providerId>';
-- 加购额度
UPDATE "Provider" SET "planOverrides" = '{"videoMbMonth": 102400}' WHERE id = '<providerId>';
```

`planExpiresAt` 为空表示试用/内部商户，永不过期（按档位额度）。

## 5. 已知边界

- 视频流量为**估算计量**（时长 × 码率上限），一期对账只能按域名总量；按商户的真实流量需二期解析 CDN 离线日志。
- 若 ECS 前有 SLB，需配置 nginx realip，否则所有用户共享同一限流 IP。
- 套餐在后台开通仍为人工 SQL；自助订购/支付不在本期范围。
