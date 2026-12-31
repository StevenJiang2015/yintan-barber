# UAT 真实客户试用：阿里云部署顺序、部署指导与容量设计

> 本方案依据 `/grill-me` 对齐结论编写，面向 **5–15 家试点商户 / 100–300 位真实客户 / 高峰并发 10–30** 的真实客户 UAT 阶段。
> 关联清单：[pre_deployment.md](./pre_deployment.md) · [ENGINEERING_VIDEO_CDN_GUARDRAILS.md](../v0/ENGINEERING_VIDEO_CDN_GUARDRAILS.md) · [PRE_LAUNCH_ASSESSMENT.md](../PRE_LAUNCH_ASSESSMENT.md)

---

## 一、已对齐的关键决策

| 决策项 | UAT 最终选型 | 关键理由与代码约束 |
|---|---|---|
| **目标容量** | 5–15 家商户、100–300 客户、并发 10–30、在架房源 ≤ 500 套、日新增视频 ≤ 30 条 | 单台 ECS + 单节点 RDS 足够支撑，无需 SLB |
| **部署架构** | `docker-compose.yml`（`nginx + web + cron`）+ GitHub Actions → 阿里云 ACR（个人版免费） | ECS 免编译、低内存占用、按镜像 tag 秒级回滚；`cron` 使用 Alpine 内置 BusyBox `wget`（免 `apk add curl`） |
| **入口拓扑** | 不上 SLB，大陆 ECS `nginx` 直连 80/443 | 仅在备案前挂香港/新加坡反代机期间开启 `realip`，切回大陆后关闭 |
| **备案空窗期** | 大陆 ECS 先 HTTPS 跑冒烟（`WECHAT_MODE=off`）；微信测试号阶段临时挂香港/新加坡轻量机反代 | 大陆 ECS 阻断未备案域名 80/443；且 `src/core/session.ts` 生产态 Cookie `yb_sid` 强制 `secure: true`，**纯 HTTP 公网 IP 无法保存登录态** |
| **数据库** | 阿里云 RDS PostgreSQL 16/17（同 VPC 内网直连，自动备份，`TimeZone=UTC`） | Schema 仅需 `btree_gist` 扩展（暂未使用 `pgvector`），`/api/health` 强制校验会话时区为 `UTC` |
| **OSS 与 CDN** | 复用现有 `rental-agent` 无地域桶（`oss-rg-china-mainland`）；备案后挂 `img.` + `media.` 双 CDN | 无 CDN 时 `signedVideoUrl()` 自动回退 OSS V1 临时只读签名；上传与 ASR 拉流均不经过 ECS 流量 |
| **短信与通知** | `DEMO_MODE=false`、`LLM_MODE=dashscope`、`SMS_MODE=mock`（验证码 `123456`）+ 企微群机器人 | `src/core/adapters/sms.ts` 中 `aliyun` 尚未实现（启用会直接报错），需与短信签名审核并行补实现 |
| **初始化数据** | `migrate deploy` + `geo:sync` + `kb:sync` + 保留「银滩样板间」演示商户，真实商户走正常录房 | `db:seed:rental` 会创建 2 家演示商户 / 6 套房源（均已指向 `rental-agent` 相对 OSS key） |

---

## 二、总体演进架构（三阶段零代码切换）

```mermaid
flowchart LR
  subgraph PA["阶段 A：当天（备案前）"]
    U1["内测手机 / 浏览器"] -->|"HTTPS（IP 证书）\nWECHAT_MODE=off"| N1["大陆 ECS nginx\n（无 realip）"]
  end

  subgraph PB["阶段 B：第 2–20 天（微信测试号并行）"]
    U2["微信真机 / 测试号\nWECHAT_MODE=test"] -->|"HTTPS（测试域名）"| HK["香港/新加坡轻量机\nnginx 反代"]
    HK -->|"HTTPS + X-Forwarded-For"| N2["大陆 ECS nginx\n（开 realip 信任 HK IP）"]
  end

  subgraph PC["阶段 C：ICP 备案通过后（正式切换）"]
    U3["微信服务号 + 正式域名\nWECHAT_MODE=prod"] -->|"HTTPS（备案域名）"| N3["大陆 ECS nginx\n（关闭 realip）"]
    U3 -->|"图片 / 私有视频 A 型鉴权"| CDN["阿里云双 CDN\nimg. + media."]
  end

  N1 --> W["web（Next.js standalone）+ cron"]
  N2 --> W
  N3 --> W
  W --> RDS["阿里云 RDS PG 16/17\n（同 VPC 内网 / UTC）"]
  W --> AI["阿里云百炼\nDashScope / ASR / VLM"]
  U1 -.->|"直传 PostObject / V1 签名播放"| OSS["OSS rental-agent\n（私有视频 + Policy 图片）"]
  U2 -.->|"直传 PostObject / V1 签名播放"| OSS
  CDN -->|"私有回源"| OSS
```

---

## 三、推荐实现顺序与并行排期

| 轨道 | 阶段 | 负责方 | 预计耗时 | 依赖关系与关键产出 |
|---|---|---|---|---|
| **轨 1（主链路）** | 1. 买大陆 ECS（**包年包月 ≥ 3 个月**）+ RDS PG 16/17（同 VPC）+ 建 ACR 个人版 | 自己 | 1–2 小时 | 立刻拿到 **ICP 备案服务号**；配置 RDS `TimeZone=UTC` 与白名单 |
| **轨 1（主链路）** | 2. 配置 GitHub Secrets + 触发 `.github/workflows/acr-build.yml` + 镜像转存 `nginx`/`alpine` | 自己 | 0.5 小时 | ACR 具备 `yintan-app`、`yintan-migrate`、`nginx`、`alpine` |
| **轨 1（主链路）** | 3. ECS 跑通 `docker-compose.yml` + `migrate` + `geo:sync` + `kb:sync` + 样板间 + 企微机器人 | 自己 | 1 小时 | `/api/health` 返回 `{"ok":true,"db":"up","timezone":"UTC"}` |
| **轨 1（主链路）** | 4. 非微信全链路真机冒烟（HTTPS 访问、`WECHAT_MODE=off`、`DEMO_MODE=false`） | 自己 | 0.5 小时 | 验证视频直传 → ASR → 上架 → 搜口播 → 验签 → 预约 |
| **轨 2（并行审批）** | 域名购买与实名 → 提交 **ICP 备案**（使用轨 1 的 ECS 备案服务号） | 合作伙伴 | 1–2 天 + **7–20 工作日** | 全程最长卡点，第 1 天拿到备案服务号后立即提交 |
| **轨 2（并行审批）** | 注册 **微信服务号 + ¥300 认证 + 申请模板消息** | 合作伙伴 | 1–5 工作日 | 可与备案并行；「网页授权/JS 安全域名」需等备案通过后再配 |
| **轨 2（并行审批）** | 申请 **阿里云短信签名 & 模板**，同时在代码补实现 `src/core/adapters/sms.ts` 的 `aliyunSend` | 合作伙伴 + 自己 | 3–10 工作日 | 过审前 UAT 维持 `SMS_MODE=mock`（验证码 `123456`） |
| **轨 3（微信测试）** | 买最便宜香港/新加坡轻量机（1 个月）→ 绑测试域名 + HTTPS → 大陆 ECS 开 `realip` → 接入 **微信测试号**（`WECHAT_MODE=test`） | 自己 | 1 小时 | 无需等备案，立即让首批试点商户和客户在微信内测 OAuth + 带参二维码 + 模板消息 |
| **轨 4（切换上线）** | 备案通过 → DNS 切回大陆 ECS + 停 HK 机 + 关 `realip` → 切 `WECHAT_MODE=prod` + `WECHAT_AES_KEY` → 接 `img.` / `media.` 双 CDN + 短信切换 | 自己 + 合作伙伴 | 2 小时 | 正式进入商业收费阶段 |

---

## 四、UAT 容量规模设计（5–15 商户 / 100–300 客户 / 10–30 并发）

### 4.1 计算、内存与带宽规格

| 组件 | 推荐规格 | 最低可用 | 估算依据与说明 |
|---|---|---|---|
| **大陆 ECS** | **4C8G**（包年包月 ≥ 3 个月，60GB ESSD） | 2C4G（40GB ESSD） | 镜像已在 GitHub Actions 构建，ECS 运行态仅 `web`（~0.5–1.5GB）+ `nginx`（<100MB）+ `cron`（<32MB）；4C8G 可稳妥应对 30 并发 SSE 与突发 |
| **ECS 公网带宽** | **按使用流量，峰值 50–100 Mbps** | 固定 3–5 Mbps | 图片和视频**完全不经过 ECS**；ECS 只出 HTML / JSON / SSE 文本，30 并发日常流量 < 5 Mbps，按流量计费更能省钱且抗瞬间加载峰值 |
| **RDS PostgreSQL** | **PostgreSQL 16/17 高可用版 2C4G**（100GB ESSD） | 基础版 1C2G（50GB ESSD） | 单 Node 进程 `pg.Pool` 默认上限 10 连接，RDS 2C4G 通常提供 400+ `max_connections`；查询均为毫秒级，足够支撑 30 并发 + `cron` 任务 |
| **临时 HK/SG 轻量机** | 1C1G/2C2G（按月，用完即销毁） | 1C1G | 仅做 TLS 终结与 nginx 反代到大陆 ECS，选离大陆近的香港/新加坡节点（延迟约 30–80ms） |

> 注意：`docker-compose.yml` 默认给 `web` 设 `mem_limit: 1536m`。若买 **4C8G** 可在 `.env` 设为 `WEB_MEM_LIMIT=3072m`；若买 **2C4G** 保持 `1536m` 即可。

### 4.2 OSS 存储与视频/图片流量估算

- **单条视频估算**：按 `VIDEO_MAX_KBPS=3400` 码率上限，一条 30–60 秒竖屏房源视频约 **12–25 MB**（上传接口硬限制 ≤ 100 MB、≤ 3 分钟）。
- **新增存储**：`30 条/天 × 20 MB ≈ 600 MB/天 ≈ 18 GB/月`，加上每套房 3–9 张图片/封面（单图 ≤ 10 MB，常见 0.5–2 MB），UAT 两个月累计 OSS 存储约 **40–80 GB**（成本极低）。
- **外网播放流量（关键成本项）**：
  - 按真实活跃度假设：日活客户 30–80 人 × 人均播放 3–5 次 × 15–20 MB ≈ **1.5–8 GB/天（45–240 GB/月）**。
  - 按套餐最坏上界：15 家商户 × `BASIC` 20 GB/月 = 300 GB/月（若为 `STANDARD` 60 GB/月 = 900 GB/月），代码层已按商户自然月自动扣减并超额降级封面。
  - **过渡期建议**：备案前无 CDN，播放走 OSS V1 临时签名会产生 **OSS 公网下行流量**（比 CDN 贵）。建议在阿里云 OSS 控制台设 **日下行流量告警（如 20 GB/天）**，按需购买最小档 OSS 下行流量包；备案通过后立刻切换双二级域名 CDN + **中国内地 CDN 流量包**，冷启动先设 **日流量封顶 50 GB**（预警 30 GB），放量后再调至 200 GB / 120 GB。

### 4.3 阿里云百炼（AI / ASR / VLM）用量与配额设计

- **录房解析成本**：`≤30 条/天 ×（60s paraformer-v2 ASR + qwen-plus 结构化抽取 + 偶发无声视频 VLM 兜底）` 通常 **< ¥5/天**。
- **建议 `.env` 配额阈值**（兼顾防刷账单与多客户同门店 Wi-Fi 共享 IP 不误伤）：

```env
AI_DAILY_QUOTA="30"              # 单用户/天
AI_DAILY_IP_QUOTA="200"          # 单 IP/天（较默认 120 适当放宽，防止门店 Wi-Fi 多人试用误触发降级）
AI_DAILY_GLOBAL_QUOTA="3000"     # 平台全局/天（覆盖 100–300 客户日活；同时在百炼控制台配置日/月预算告警）
AI_COMPARE_DAILY_AGG_QUOTA="500" # 聚合态每日 AI 对比上限
```

---

## 五、分步部署实操指导

### 5.1 阿里云 RDS PostgreSQL 初始化检查

1. 创建与 ECS **同地域、同 VPC** 的 RDS PostgreSQL 16 或 17 实例。
2. **参数设置**：确认 `TimeZone` 为 `UTC`（如不是，在控制台修改参数并重启，`/api/health` 会强校验）。
3. **白名单**：添加 ECS 内网 IP（或 VPC 网段）。
4. **数据库与账号**：新建数据库 `yintan` 与高权限/标准账号（需允许在目标库执行 `CREATE EXTENSION IF NOT EXISTS btree_gist;`）。
5. **备份策略**：开启每日自动备份，保留 7–14 天。

### 5.2 GitHub Actions + 阿里云 ACR 配置

1. 在阿里云 ACR 控制台开通 **个人版（免费）**，创建命名空间（如 `yintan-prod`）及两个私有仓库：`yintan-app`、`yintan-migrate`（再可选建 `nginx`、`alpine` 用于转存基础镜像）。
2. 在 GitHub 仓库 `Settings → Secrets and variables → Actions` 添加：
   - Secrets：`ACR_USERNAME`、`ACR_PASSWORD`
   - Variables（或 Secrets）：`ACR_REGISTRY`（如 `crpi-xxxx.cn-qingdao.personal.cr.aliyuncs.com`）、`ACR_NAMESPACE`（如 `yintan-prod`）
3. 推送 `main` 或手动触发 **`Build and Push ACR`** 工作流（`.github/workflows/acr-build.yml`），会自动校验 `docker-compose.yml`、构建推送 `yintan-app` 与 `yintan-migrate`，并在 ACR 缺少基础镜像时自动转存 `nginx:1.27-alpine` 与 `alpine:3.20`（也可在手动触发时勾选 `mirror_base_images` 强制重新同步）。
4. **手动转存基础镜像（备用）**：若需从本机或临时 HK 机手动补推，执行：

```bash
docker login <ACR_REGISTRY>
docker pull --platform linux/amd64 nginx:1.27-alpine
docker tag nginx:1.27-alpine <ACR_REGISTRY>/<ACR_NAMESPACE>/nginx:1.27-alpine
docker push <ACR_REGISTRY>/<ACR_NAMESPACE>/nginx:1.27-alpine

docker pull --platform linux/amd64 alpine:3.20
docker tag alpine:3.20 <ACR_REGISTRY>/<ACR_NAMESPACE>/alpine:3.20
docker push <ACR_REGISTRY>/<ACR_NAMESPACE>/alpine:3.20
```

> 若 GitHub Actions 构建时报 Docker Hub 基础镜像限流，可在 ACR 转存 `node:22-alpine` 并在 workflow 中传 build-arg `NODE_IMAGE`。

### 5.3 ECS 安装环境与 `.env` 配置

在大陆 ECS 安装 Docker 与 Compose 插件后，拉取代码目录（或仅同步 `docker-compose.yml` 与 `deploy/`），登录 ACR：

```bash
docker login <ACR_REGISTRY>
```

在项目根目录创建 `.env`（`chmod 600 .env`，**严禁提交 git**）：

```env
# === 镜像地址（ACR） ===
APP_IMAGE="<ACR_REGISTRY>/<ACR_NAMESPACE>/yintan-app:latest"
MIGRATE_IMAGE="<ACR_REGISTRY>/<ACR_NAMESPACE>/yintan-migrate:latest"
NGINX_IMAGE="<ACR_REGISTRY>/<ACR_NAMESPACE>/nginx:1.27-alpine"
CRON_IMAGE="<ACR_REGISTRY>/<ACR_NAMESPACE>/alpine:3.20"
WEB_MEM_LIMIT="3072m"

# === 基础 ===
DATABASE_URL="postgresql://<DB_USER>:<DB_PASS>@<RDS_INTERNAL_HOST>:5432/yintan?sslmode=prefer"
DIRECT_DATABASE_URL=""
# 阶段 A 填 https://<ECS_IP>；阶段 B 填 https://<测试域名>；阶段 C 填 https://<备案域名>（末尾不要带 /）
APP_BASE_URL="https://<当前对外访问域名或IP>"
# 分别用 openssl rand -hex 32 / 24 生成
SESSION_SECRET="<随机64位hex>"
TOKEN_SECRET="<随机64位hex>"
CRON_SECRET="<随机48位hex>"
DEMO_MODE="false"

# === 大模型（阿里云百炼） ===
LLM_MODE="dashscope"
DASHSCOPE_API_KEY="<百炼Key>"
DASHSCOPE_BASE_URL="https://dashscope.aliyuncs.com/compatible-mode/v1"
LLM_MODEL="qwen-plus"
LLM_FAST_MODEL="qwen-turbo"
LLM_EMBED_MODEL="text-embedding-v3"
LLM_EMBED_DIMENSIONS="512"
LLM_ASR_MODEL="paraformer-v2"
LLM_VLM_MODEL="qwen-vl-plus"
AI_DAILY_QUOTA="30"
AI_DAILY_IP_QUOTA="200"
AI_DAILY_GLOBAL_QUOTA="3000"
AI_COMPARE_DAILY_AGG_QUOTA="500"

# === 微信（阶段 A: off；阶段 B: test；阶段 C: prod） ===
WECHAT_MODE="off"
WECHAT_APPID=""
WECHAT_SECRET=""
WECHAT_TOKEN=""
WECHAT_AES_KEY=""
WECHAT_TPL_GENERIC=""

# === 短信（aliyunSend 未实现前 UAT 维持 mock，验证码固定 123456） ===
SMS_MODE="mock"

# === 媒体（复用 rental-agent 无地域桶；备案后补 MEDIA_BASE_URL 与 MEDIA_CDN_AUTH_KEY） ===
OSS_REGION="oss-rg-china-mainland"
OSS_BUCKET="rental-agent"
OSS_IMAGE_BUCKET=""
OSS_ENDPOINT=""
OSS_ACCESS_KEY_ID="<RAM子账号AK>"
OSS_ACCESS_KEY_SECRET="<RAM子账号SK>"
IMAGE_BASE_URL="https://rental-agent.oss-rg-china-mainland.aliyuncs.com"
MEDIA_BASE_URL=""
MEDIA_CDN_AUTH_KEY=""
MEDIA_CDN_AUTH_TTL="1800"
VIDEO_MAX_KBPS="3400"

# === 运维告警 ===
OPS_WECOM_WEBHOOK="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=<KEY>"
```

**别忘了同步更新 OSS Bucket CORS 白名单**：在 `rental-agent` 控制台将当前阶段使用的 `https://` 源站（阶段 A 的 `https://<ECS_IP>`、阶段 B 的 `https://<测试域名>`、阶段 C 的 `https://<备案域名>`）加入 `AllowedOrigins`（Methods 含 `GET, HEAD, POST, PUT`，暴露 `ETag, x-oss-request-id`）。

### 5.4 HTTPS 证书与 `nginx` 启动前准备

1. **阶段 A（大陆 ECS 裸 IP 冒烟）**：由于 `yb_sid` Cookie 强制 `secure: true`，不能走纯 HTTP。将 IP SSL 证书（或内测临时自签证书）放到 `deploy/certs/fullchain.pem` 与 `deploy/certs/privkey.pem`，并把 `deploy/nginx/default.conf` 中的 `server_name example.com;` 临时改为 `server_name _;`。
2. **阶段 B（香港/新加坡反代机 + 微信测试号）**：
   - 将测试域名（如 `uat.example.com`）解析到 HK/SG 轻量机，在该机用 `acme.sh` / `certbot` 签发正式 HTTPS 证书，参考 `deploy/nginx/hk-proxy.conf.example` 启动反代（注意大陆 ECS 安全组放行反代机到 443）。
   - 在大陆 ECS 的 `deploy/nginx/default.conf` 中取消 `realip` 注释，填入 **`set_real_ip_from <HK_PROXY_IP>/32;`**（详情见 `deploy/nginx/realip.conf.example`），然后执行 `docker compose exec nginx nginx -s reload`。
   - 将大陆 ECS `.env` 中 `APP_BASE_URL` 改为 `https://uat.example.com`，`WECHAT_MODE="test"` 并填入测试号 `WECHAT_APPID` / `WECHAT_SECRET` / `WECHAT_TOKEN` / `WECHAT_TPL_GENERIC`，重启 `web`：`docker compose up -d --no-build web`。
   - **微信测试号后台配置**：
     - 「接口配置信息 URL」：`https://uat.example.com/api/wechat`（Token 与 `.env` 一致）
     - 「网页授权获取用户基本信息」域名：`uat.example.com`（不带 `https://` 与路径）
     - 创建通用测试模板：`{{title.DATA}} {{detail.DATA}} {{remark.DATA}}`，模板 ID 填入 `WECHAT_TPL_GENERIC`
3. **阶段 C（备案通过切回大陆 ECS）**：
   - DNS 将正式域名解析到大陆 ECS，签发正式证书放到 `deploy/certs/`。
   - `deploy/nginx/default.conf` 中 `server_name` 改为正式域名，并**重新注释/关闭 `realip`**（除非你后续加了 SLB/ALB）。
   - 上传微信服务号 `MP_verify_xxx.txt` 到 `deploy/wechat-verify/`，在服务号后台配齐业务域名/JS 安全域名/网页授权域名。
   - 切 `.env`：`APP_BASE_URL`、`WECHAT_MODE="prod"`、正式 `WECHAT_APPID/SECRET/TOKEN/AES_KEY`、双 CDN 的 `IMAGE_BASE_URL` / `MEDIA_BASE_URL` / `MEDIA_CDN_AUTH_KEY` / `MEDIA_CDN_AUTH_TTL="1800"`，然后重启服务并销毁临时 HK/SG 机。

### 5.5 首次迁移、初始化数据与启动

> `Dockerfile` 的 `migrator` 阶段已内置 `prisma`、`tsx`、`src`、`scripts`、`data`、`knowledge`，ECS 无需安装 Node.js。

```bash
# 1. 拉取镜像
docker compose pull

# 2. 执行数据库迁移（含 btree_gist 扩展）
docker compose --profile tools run --rm migrate

# 3. 同步共享城市/小区主数据与知识库（含向量）
docker compose --profile tools run --rm migrate npm run geo:sync
docker compose --profile tools run --rm migrate npm run kb:sync

# 4. 可选：导入「银滩样板间」演示数据（会建 2 家演示商户 / 6 套房源，图片视频已引用 rental-agent）
#    如仅希望对外展示 1 家样板间，导入后可在库里停用另一家演示商户（status='PAUSED'）
docker compose --profile tools run --rm migrate npm run db:seed:rental

# 5. 创建真实试点商户并获取 OWNER 绑定链接（5–15 家逐个创建；--city 须为 data/geo/*.json 中已同步的城市 ID，如 yintan）
docker compose --profile tools run --rm migrate npm run rental:merchant:create -- --id <provider-id> --city <city-id> --name "<门店名称>" --plan STANDARD

# 6. 启动 web + cron + nginx（cron 与 nginx 会等 web /api/health 通过后再就绪）
docker compose up -d --no-build

# 7. 查看状态与日志
docker compose ps
docker compose logs -f --tail=100 web cron nginx
```

### 5.6 日常发版与回滚

```bash
# 发版：等待 GitHub Actions 推送完成 → 在 ECS 拉取、迁移、重启
docker compose pull
docker compose --profile tools run --rm migrate
docker compose up -d --no-build

# 回滚：将 .env 中的 APP_IMAGE / MIGRATE_IMAGE 改为上一个 sha-xxxxxxx 标签
docker compose pull && docker compose up -d --no-build
```

---

## 六、真机全链路冒烟验收清单

### 6.1 基础设施与安全验收

- [ ] `https://<域名或IP>/api/health` 返回 HTTP 200 且 `{"ok":true,"db":"up","timezone":"UTC"}`
- [ ] `https://<域名或IP>/api/cron/tick` 从公网访问返回 **403**（已被 nginx 拦截，仅容器内网可调）
- [ ] `docker compose logs cron` 无连续 `FAILED` 报错；`docker compose ps` 中 `web` 为 `healthy`
- [ ] 连续刷新页面 3 次，确认浏览器/微信 Cookie 中 `yb_sid` 持续存在（不会重复建匿名用户）
- [ ] 阶段 B（HK 反代期）确认应用 `AuditLog` 或 AI 配额键中的客户端 IP 是手机真实公网 IP，而不是 HK 反代机 IP
- [ ] 无签名直连 OSS 视频 URL（`https://rental-agent.oss-rg-china-mainland.aliyuncs.com/providers/.../videos/...mp4`）返回 **403**；无签名直连图片 URL 返回 **200**
- [ ] `OPS_WECOM_WEBHOOK` 能收到告警消息（或绑定一个商户 `wecomWebhook` 验证预约下单推送）

### 6.2 业务全链路真机冒烟（必跑）

1. **上传 30 秒口播视频**：微信真机打开商户工作台 `/rental?m=properties`（若为阶段 A，用手机浏览器打开 HTTPS），录/选 1 条 **30 秒带口播视频**（特意在口播里说一个唯一细节词，例如“阳台装了电动晾衣架”），确认浏览器直传 OSS 返回 200。
2. **等待草稿就绪**：提交草稿后观察 `after()` 异步解析（失败或进程重启时 `cron` 会在 1 分钟内接管），草稿状态变为 `READY` 且识别出标题/户型/口播细节。
3. **10 秒确认上架**：核对红黄框缺失字段后点击确认上架，确认在架房源计数 `+1` 且出现在「我的房源」。
4. **C 端搜索口播细节词**：打开该商户私域链接 `?p=<providerId>`，在 AI 对话中搜刚才口播里的细节词（如“哪套有电动晾衣架”），确认命中该房源并透出 `视频口播提及「…」`。
5. **点播视频验签**：点击卡片视频播放，确认 `POST /api/rental/media/{id}/play` 返回带签名的短时效 URL（阶段 A/B 为 OSS V1 临时签名；阶段 C 为 CDN A 型鉴权 URL），且可拖动进度条正常播放。
6. **预约微信视频带看**：选时段 → 短信验号（UAT 阶段填 `123456`）→ 点确定性确认卡下单 → 确认企微机器人 / 微信测试号模板消息收到新订单通知，商户工作台「订单」Tab 可一键确认。

---

## 七、备份、运维与上线后收尾事项

- **数据备份**：RDS 开启每日自动备份（保留 14 天）；首次正式邀请客户前做一次恢复到临时库演练。
- **日志与磁盘**：`docker-compose.yml` 已配置单容器 `json-file` 日志上限 `20m × 5 = 100m`（三服务总上限 ~300MB），定期检查 `df -h` 与 Docker 无用镜像清理（`docker image prune -f`）。
- **监控告警**：
  - 阿里云云监控：ECS CPU > 80%、内存 > 85%、磁盘 > 80%；RDS CPU / 连接数 / 磁盘 > 80%。
  - OSS / CDN：阶段 A/B 配 OSS 日下行 20 GB 告警；阶段 C 配 CDN 日流量 120 GB 预警 + 200 GB 硬封顶（冷启动期可先 30 GB / 50 GB）。
  - 百炼控制台：日/月消费预警。
- **后续代码待办（备案/短信并行推进）**：
  - 补实现 `src/core/adapters/sms.ts` 中的 `aliyunSend`，审核通过后切 `SMS_MODE="aliyun"`。
  - 若后续需要给商户开通/续费免手敲 SQL，再补平台运营极简后台。
