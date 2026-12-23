# 视频 CDN 流量护栏：阿里云控制台配置清单

> 配套代码：`src/core/media.ts`（`signedVideoUrl` / `signCdnTypeA`）、`src/scenes/rental/domain/media-play.ts`、`POST /api/rental/media/[id]/play`、`src/core/plan.ts`。
> 目标：视频**只能**通过应用按次签发的短时效链接播放；任何绕过签名的访问都失败；最坏单日损失可预知。

## 1. OSS

| 项 | 设置 |
|---|---|
| 目录规范 | 视频 `providers/{providerId}/videos/…`；房源/视频封面与多图 `providers/{providerId}/posters/…`；小区共享封面 `shared/communities/{communityId}.jpg`（导入与直传非 DEMO_MODE 强制校验视频前缀） |
| 读写权限 | **推荐两个 Bucket**：视频 Bucket **私有**（`OSS_BUCKET` + `MEDIA_BASE_URL`）；图片 Bucket 公共读（`OSS_IMAGE_BUCKET` + `IMAGE_BASE_URL`，继续用 `x-oss-process` 缩放 WebP）。单 Bucket 时用 Bucket Policy 只对 `providers/*/posters/*` 与 `shared/*` 授予匿名读 |
| 图片缩放与 CDN 参数 | **数据库一律存相对 OSS key（不存完整域名）**，换域名/切 CDN 只改 `IMAGE_BASE_URL`；确保图片 Bucket 默认开启 `x-oss-process`（用于 `image/resize,w_<360|750|1440>/format,webp`）；若图片挂了 CDN，**缓存 key 必须保留 `x-oss-process` 查询参数**（不要过滤参数，否则缩略图与原图会串缓存） |
| 防盗链 | 视频 Bucket 无需配置（私有）；图片 Bucket 配 Referer 白名单并**允许空 Referer**（微信内置浏览器常不带 Referer） |
| 存量外链搬迁 | 配好 `OSS_*` 后可执行 `npm run images:migrate-oss -- --dry-run` 预览，再跑 `npm run images:migrate-oss` 将演示期的 Unsplash 外链图片一键搬迁到 OSS 相对 key |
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

## 7. 存量外链图片一键搬迁到阿里云 OSS（`scripts/migrate-images-to-oss.ts`）

用于将演示期的外部图片 URL（如 Unsplash）批量搬迁为**相对 OSS key**（数据库不存完整域名，后续换域名/切 CDN 仅需改 `.env` 的 `IMAGE_BASE_URL`）。

### 7.1 前置配置（`.env`）
```env
OSS_REGION="oss-cn-qingdao"
OSS_BUCKET="<私有视频桶名>"
OSS_IMAGE_BUCKET="<公读图片桶名，若单桶则留空>"
OSS_ACCESS_KEY_ID="<RAM 子账号 AK>"
OSS_ACCESS_KEY_SECRET="<RAM 子账号 SK>"
IMAGE_BASE_URL="https://<图片桶或图片CDN域名>"
```
- RAM 子账号需对 `shared/*` 与 `providers/*/posters/*` 拥有 `oss:PutObject` 权限；
- 若图片挂了 CDN，请确保 CDN 缓存 key **保留 `x-oss-process` 查询参数**（不要过滤参数），并开启**允许空 Referer**。

### 7.2 操作步骤
```bash
# 1. 先预览扫描结果与目标 OSS key（不上传、不改库）
npm run images:migrate-oss -- --dry-run

# 2. 确认无误后正式执行搬迁（下载 → 上传 OSS → 回写 DB 相对 key）
npm run images:migrate-oss

# 3. 再次预览应显示「共发现 0 条外链图片记录」（脚本天然幂等）
npm run images:migrate-oss -- --dry-run
```

### 7.3 搬迁范围与映射规则
| 数据库字段 | 目标相对 OSS key |
|---|---|
| `Community.coverPosterKey` | `shared/communities/{communityId}.{ext}` |
| `Property.coverPosterKey` | `providers/{providerId}/posters/prop-{propertyId}.{ext}` |
| `PropertyMedia.storageKey`（仅 `type=IMAGE`） | `providers/{providerId}/posters/media-img-{mediaId}.{ext}` |
| `PropertyMedia.posterKey` | `providers/{providerId}/posters/media-poster-{mediaId}.{ext}` |

### 7.4 说明与回退
- **安全默认**：未检测到 OSS 图片桶凭据时，即使不传 `--dry-run` 也会自动按预览模式运行，不会误改数据库；
- **去重下载**：同一外链 URL 在内存缓存中只下载一次；单条失败会记录错误并继续处理其余记录，重跑即可补迁失败项；
- **上线验收**：重启应用（确保读取新的 `IMAGE_BASE_URL`），打开 `/rental` 与 `/rental/listings`，检查浏览器 Network 中图片请求是否全部指向 `IMAGE_BASE_URL` 且带 `?x-oss-process=image/resize,w_<360|750|1440>/format,webp` 返回 `200`。
- **同步种子文件（可选）**：搬迁完成后，可顺手将 `prisma/seed-rental.ts` 中的 `unsplash(...)` 替换为对应的相对 OSS key，避免后续重跑 seed 时把演示图片改回外链。

## 8. 阶段一实操清单：单 Bucket + 无 CDN 先行接入（可直接照搬）

> 适用场景：先用 **1 个私有 Bucket** 跑通「浏览器直传 + 图片/封面公读 + 私有视频短时效播放 + 存量迁移」，后续域名备案/CDN 就绪后只需追加第 2 节的 CDN A 型鉴权配置（零迁移、零改库）。

### 8.1 创建 Bucket（阿里云 OSS 控制台）
- **读写权限（ACL）**：**私有**（严禁整桶设为公共读，避免视频被绕过计量直接盗刷源站流量）。
- **阻止公共访问**：若需为图片/封面配置 Bucket Policy，请在控制台「阻止公共访问」中关闭拦截。
- **版本控制 / 冗余**：按需默认（标准存储、本地冗余即可）。

### 8.2 Bucket Policy（仅放行图片与封面匿名只读，不开放 ListObjects）
将 `<BUCKET>` 替换为你的 Bucket 名：
```json
{
  "Version": "1",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["oss:GetObject"],
      "Principal": ["*"],
      "Resource": [
        "acs:oss:*:*:<BUCKET>/providers/*/posters/*",
        "acs:oss:*:*:<BUCKET>/shared/*"
      ]
    }
  ]
}
```

### 8.3 CORS 规则（允许浏览器直传 PostObject 与视频播放）
- **来源（AllowedOrigins）**：开发填 `http://localhost:3000`，生产填 `https://你的域名`（不建议长期用 `*`）。
- **允许 Methods**：`GET`, `HEAD`, `POST`, `PUT`
- **允许 Headers**：`*`
- **暴露 Headers**：`ETag`, `x-oss-request-id`
- **缓存时间（MaxAge）**：`600`

### 8.4 RAM 最小权限策略（绑定给专用子账号，生成 `OSS_ACCESS_KEY_ID` / `OSS_ACCESS_KEY_SECRET`）
将 `<BUCKET>` 替换为你的 Bucket 名（`oss:GetObject` 同时覆盖 `GET` 临时签名与 `HEAD` 增量去重检查）：
```json
{
  "Version": "1",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["oss:PutObject", "oss:GetObject"],
      "Resource": [
        "acs:oss:*:*:<BUCKET>/providers/*",
        "acs:oss:*:*:<BUCKET>/shared/*"
      ]
    }
  ]
}
```

### 8.5 `.env` 最小配置（无 CDN 期）
```env
OSS_REGION="oss-cn-qingdao"
OSS_BUCKET="<你的Bucket名>"
OSS_IMAGE_BUCKET=""
OSS_ENDPOINT=""
OSS_ACCESS_KEY_ID="<RAM子账号AK>"
OSS_ACCESS_KEY_SECRET="<RAM子账号SK>"
IMAGE_BASE_URL="https://<你的Bucket名>.oss-cn-qingdao.aliyuncs.com"
MEDIA_BASE_URL=""
MEDIA_CDN_AUTH_KEY=""
```
> 未配置 `MEDIA_CDN_AUTH_KEY` 时，应用层（`signedVideoUrl`）会自动回退签发 **OSS V1 临时只读 GET URL**，且保留商户 `videoMbMonth` 额度、2 小时去重、套餐过期降级与短时效 TTL；非 `DEMO_MODE` 下会打一条提醒日志提示尽快叠加 CDN 降本与日封顶。

### 8.6 一键迁移与验收步骤（仅 rental 租房场景）
```bash
# 1. 预览存量外链图片搬迁（Unsplash → 相对 OSS key）
npm run images:migrate-oss -- --dry-run
# 2. 正式搬迁图片并回写数据库
npm run images:migrate-oss

# 3. 预览本地 public/providers/*/videos/ 演示视频同步（零改库）
npm run videos:sync-oss -- --dry-run
# 4. 正式幂等上传视频（已存在且大小一致会自动跳过）
npm run videos:sync-oss
```
验收检查：
1. 浏览器直接打开 `IMAGE_BASE_URL/shared/communities/...`（无签名）→ **200**，带 `?x-oss-process=image/resize,w_360/format,webp` 返回 WebP。
2. 浏览器直接打开 `IMAGE_BASE_URL/providers/.../videos/hj-2b-walkthrough.mp4`（无签名）→ **403**。
3. 重启服务后打开 `/rental` 与 `/rental/listings`，图片全部来自 `IMAGE_BASE_URL`；点击播放视频，`POST /api/rental/media/{id}/play` 返回带 `OSSAccessKeyId` / `Expires` / `Signature` 的临时 URL 并能正常拖动播放。
4. 在商户工作台「房源」Tab 选择一条手机短视频直传，确认浏览器 Network 中直接 `POST` 到 `https://<bucket>.<region>.aliyuncs.com` 返回 `200`。
5. 后续接 CDN 时，只需将 `MEDIA_BASE_URL` 指向视频 CDN 域名并配置 `MEDIA_CDN_AUTH_KEY`（与 CDN 控制台 TTL 一致），代码零改动自动切换为 CDN A 型鉴权。
