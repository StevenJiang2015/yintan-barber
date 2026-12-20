# 视频 CDN 流量护栏：阿里云控制台配置清单

> 配套代码：`src/core/media.ts`（`signedVideoUrl` / `signCdnTypeA`）、`src/scenes/rental/domain/media-play.ts`、`POST /api/rental/media/[id]/play`、`src/core/plan.ts`。
> 目标：视频**只能**通过应用按次签发的短时效链接播放；任何绕过签名的访问都失败；最坏单日损失可预知。

## 1. OSS

| 项 | 设置 |
|---|---|
| 目录规范 | 视频 `providers/{providerId}/videos/…`；封面/图片 `providers/{providerId}/posters/…`（导入时非 DEMO_MODE 强制校验视频前缀） |
| 读写权限 | **推荐两个 Bucket**：视频 Bucket **私有**；图片 Bucket 公共读（继续用 `x-oss-process` 缩放 WebP）。单 Bucket 时用 Bucket Policy 只对 `providers/*/posters/*` 授予匿名读 |
| 防盗链 | 视频 Bucket 无需配置（私有）；图片 Bucket 配 Referer 白名单并**允许空 Referer** |
| 生命周期 | `providers/*/drafts/` 30 天自动删除（未发布草稿孤儿文件） |

## 2. CDN（视频加速域名，如 `media.example.com`）

| 项 | 设置 | 对应环境变量 |
|---|---|---|
| 源站 | 视频 OSS Bucket，开启 **私有 Bucket 回源授权** | `MEDIA_BASE_URL=https://media.example.com` |
| URL 鉴权 | **A 型鉴权**，主 Key + 备 Key，有效时长 **1800 秒** | `MEDIA_CDN_AUTH_KEY`、`MEDIA_CDN_AUTH_TTL=1800` |
| Referer 防盗链 | 白名单 `*.example.com`，**允许空 Referer**（微信 X5 播放器常不带 Referer；签名才是主防线） | — |
| IP 访问限频 | 单 IP ≤ 20 QPS | — |
| **用量封顶** | **日流量 200 GB**，触发后下线加速域名（应用自动降级为封面 + 预约视频带看） | — |
| 缓存 | `.mp4` 缓存 30 天；确认缓存 key 不含 `auth_key`（必要时开启「过滤参数」），避免每个签名都回源 | — |
| Range 回源 | 开启（拖动进度条不整文件回源） | — |
| HTTPS | 开启，强制跳转 | — |
| 离线日志 | 开启（二期按 `providers/{id}/` 路径聚合真实流量做 T+1 对账） | — |

> A 型签名过期时间 = URL 中 `timestamp` + 控制台有效时长。应用按「视频时长 × 3（10 分钟–2 小时）」回拨 `timestamp`，因此**控制台时长必须与 `MEDIA_CDN_AUTH_TTL` 一致**。

## 3. 费用与告警

| 项 | 设置 |
|---|---|
| 云监控 | CDN 域名日流量 ≥ **120 GB** 告警（短信 + 企微） |
| 费用中心 | 日消费预警；购买中国内地 CDN 下行流量包 |
| 应用对账 | `/api/cron/tick` 每日比较 CDN 域名流量与 Σ 商户估算 MB，偏差 > 30% 推送企微（`OPS_WECOM_WEBHOOK`） |

## 4. 反向代理

- nginx 已设置 `proxy_set_header X-Real-IP $remote_addr;`，应用只信任 `X-Real-IP`（`core/http.ts#clientIp`）。
- 若 ECS 前还有 **SLB/ALB**：`$remote_addr` 会变成负载均衡 IP，需启用 `ngx_http_realip_module`：`set_real_ip_from <SLB 网段>; real_ip_header X-Forwarded-For; real_ip_recursive on;`。

## 5. 上线验收

1. 直接访问 `https://media.example.com/providers/x/videos/a.mp4`（无签名）→ **403**。
2. 直接访问 OSS 视频原始地址 → **403**。
3. 签名 URL 过期后再次访问 → **403**。
4. 商户月额度设为 1 MB（`planOverrides: {"videoMbMonth": 1}`）→ 播放返回 `fallback: quota_exceeded`，前端显示封面 + 预约视频带看。
5. 手动下线加速域名 → 前端 `<video>` 报错后降级同样文案。

## 6. 本地 Demo：播放 `public/` 下的视频（无 CDN）

Demo（`DEMO_MODE=true`）且未配置 `MEDIA_BASE_URL` / `MEDIA_CDN_AUTH_KEY` 时，播放接口会把视频 key 当作 `public/` 下的相对路径：

1. 把视频放到 `public/<storageKey>`，约定与生产一致：`public/providers/{providerId}/videos/xxx.mp4`；
2. 数据库里 `PropertyMedia.storageKey` 写成同样的 key（`providers/{providerId}/videos/xxx.mp4`，种子数据已是这个格式）；
3. `POST /api/rental/media/{id}/play` 返回 `{ "status": "ok", "url": "/providers/…/xxx.mp4" }`，由 Next.js 静态托管并支持 Range 拖动；
4. 文件不存在、路径含 `..` 或非法字符时返回 `cdn_unavailable`，前端降级为封面 + 预约视频带看。

注意：生产环境（`DEMO_MODE=false`）永远不会走这条路径；`public/` 下的演示视频体积较大，默认没有纳入 git，是否提交请按需决定。已有本地库如果仍是旧路径 `rental/demo/*.mp4`，执行：

```sql
UPDATE "PropertyMedia"
SET "storageKey" = 'providers/' || "providerId" || '/videos/' || regexp_replace("storageKey", '^.*/', '')
WHERE type = 'VIDEO' AND "storageKey" LIKE 'rental/demo/%';
```
