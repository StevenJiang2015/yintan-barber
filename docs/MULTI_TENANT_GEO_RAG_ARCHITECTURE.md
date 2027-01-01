# SaaS + 私有化混部架构：地理主数据、RAG 知识库与 2C4G 容量规划

> 适用场景：**单台 2C4G 阿里云 ECS（1 个中小 SaaS 容器 + 2–4 个私有化部署容器）+ 单台 2C4G RDS PostgreSQL（一租户一独立 Database + 独立账号）+ 共用平台 OSS 桶（独立 RAM 子账号前缀隔离）**。
> 关联文档：[MULTI_CITY_GEO_AND_ISOLATION_DESIGN.md](./v0/MULTI_CITY_GEO_AND_ISOLATION_DESIGN.md) · [deployment_guide.md](./uat/deployment_guide.md) · [ENGINEERING_VIDEO_CDN_GUARDRAILS.md](./v0/ENGINEERING_VIDEO_CDN_GUARDRAILS.md)

---

## 一、核心结论（一句话讲透）

> **不是在数据库层物理合表共享，而是「Git 单一事实源统一维护 + 一次算向量、按城市扇出分发 + 租户私有 RAG 增量叠加」。**

这样设计由当前代码与 PostgreSQL 底层机制共同决定：
1. **外键硬约束**：[prisma/schema.prisma](../prisma/schema.prisma) 中 `Property` 对 `City` / `District` / `Community` 建有强外键，PostgreSQL **禁止跨 Database 建外键**，因此每个租户的 Database 内都必须有一份本地 `City / District / Community` 副本。
2. **零表结构改动 + 天然可迁走**：各私有化库自包含地理主表、公共 RAG、私有 RAG 与业务数据，不依赖任何跨库连接或中心微服务；将来客户升级独享 ECS/RDS 时，直接 `pg_dump` 整库迁走即独立运行。
3. **一次维护、处处一致、互不污染**：平台只在 Git 维护一份权威的 `data/geo/*.json` 与 `knowledge/rental/<city>/*.md`，同步器按租户清单**只把该客户经营的城市数据**写入其库，并跳过 `private/` 命名空间，绝不覆盖私有化客户的独家知识文档。

---

## 二、总体部署与数据流架构

```mermaid
flowchart TB
  subgraph SSOT["平台单一事实源（Git 仓库）"]
    GEO["data/geo/<city>.json\n标准城市 / 片区 / 小区"]
    PKB["knowledge/rental/<city>/*.md\n平台公共 RAG 文档"]
    TKB["tenants/<tenantId>/knowledge/...\n私有化客户专属 RAG 文档"]
  end

  subgraph SYNC["运维扇出同步（一次算向量 → 多库分发）"]
    RUNNER["migrate / tenant-sync 任务\n按 contentHash 缓存向量\n0 重复调用 Embedding API"]
  end

  GEO --> RUNNER
  PKB --> RUNNER
  TKB --> RUNNER

  subgraph ECS["阿里云 ECS（2C4G，上限 ≤5 个应用容器）"]
    NGX["共用 nginx（1 个容器）\n按域名分流 + 禁外网 /api/cron"]
    CRON["共用 cron（1 个容器）\n每分钟依次触发各容器 /api/cron/tick"]
    SAAS["web-saas 容器\nsaas.example.com"]
    P1["web-tenant-a 容器\na.client.com"]
    P2["web-tenant-b 容器\nb.client.com"]
    NGX --> SAAS & P1 & P2
    CRON -.-> SAAS & P1 & P2
  end

  subgraph RDS["阿里云 RDS PostgreSQL 16/17（2C4G，一库一账号）"]
    DB0[("db_saas\n角色: role_saas\n全量激活城市")]
    DB1[("db_tenant_a\n角色: role_tenant_a\n仅北海 + 私有 RAG")]
    DB2[("db_tenant_b\n角色: role_tenant_b\n仅银滩 + 私有 RAG")]
  end

  SAAS --> DB0
  P1 --> DB1
  P2 --> DB2
  RUNNER ==> DB0 & DB1 & DB2

  subgraph OSS["阿里云 OSS（rental-agent 共用桶）"]
    SHARED["shared/communities/*\n公读小区封面（平台运维写）"]
    PRIV0["providers/saas-*/...\nRAM-saas 独立读写"]
    PRIV1["providers/tenant-a-*/...\nRAM-tenant-a 仅限本前缀"]
    PRIV2["providers/tenant-b-*/...\nRAM-tenant-b 仅限本前缀"]
  end
```

---

## 三、数据分层与共享/隔离矩阵

| 数据层级 | 对应表 / 存储 | 共享 or 隔离 | 权威维护方 | 说明 |
|---|---|---|---|---|
| **1. 地理主数据** | `City` / `District` / `Community` | **源头统一共享，按城分发副本** | 平台管理员 | 统一命名、别名、坐标、供暖/距海距离与标准封面，杜绝重名脏数据；客户提新小区走工单合入主库后同步 |
| **2. 平台公共 RAG** | `KnowledgeDoc` / `KnowledgeChunk`（`slug` 为 `rental/<city>/...`） | **源头统一共享，按城分发副本** | 平台管理员 | 城市综述、片区对比、小区优缺点与买房/旅居攻略；一次算向量后分发至各库 |
| **3. 租户私有 RAG** | `KnowledgeDoc` / `KnowledgeChunk`（`slug` 为 `private/<tenant>/<city>/...`） | **按租户库严格隔离** | 对应私有化客户（平台代录或未来后台上传） | 门店介绍、佣金与服务承诺、独家选房话术、内部 FAQ；平台同步公共库时**严禁碰触 `private/` 前缀** |
| **4. 房源与口播 RAG** | `Property.descriptionEmbedding`、`PropertyMedia.transcript` | **按租户库天然隔离** | 各商户自己录房生成 | 本来就在各自 `Property` 表中，不同客户天然零交集 |
| **5. 交易与线索数据** | `Provider` / `User` / `Conversation` / `PropertyOrder` / `AuditLog` | **按库 + 独立 DB 账号隔离** | 各容器运行时读写 | 跨库账号零权限，单客户误操作或导出不影响其他租户 |
| **6. 媒体资产** | OSS `shared/*` vs `providers/<id>/*` | **封面共享 + 房源视频按 RAM 前缀隔离** | 平台运维 / 各商户直传 | `shared/communities/*` 全员公读；私有化容器使用受限 RAM 子账号，仅能读写自己 `providers/<prefix>/*` |

---

## 四、Geo 与 RAG 统一管理与增量叠加设计

### 4.1 命名空间约定（零改 Prisma Schema）

当前 [prisma/schema.prisma](../prisma/schema.prisma) 中 `KnowledgeDoc` 的唯一键为 `@@unique([sceneId, slug])`，无需改表即可通过 `slug` 前缀彻底区分公共与私有文档：

| 文档类型 | Git 存放路径 | 数据库 `slug` 格式 | 谁能写 / 删 |
|---|---|---|---|
| 平台公共 RAG | `knowledge/rental/<cityId>/<name>.md` | `rental/<cityId>/<name>` | 平台公共同步（只管理非 `private/` 前缀） |
| 私有化客户 RAG | `tenants/<tenantId>/knowledge/rental/<cityId>/<name>.md` | `private/<tenantId>/rental/<cityId>/<name>` | 仅同步到 `<tenantId>` 对应库，公共同步绝不覆盖 |

> **关键代码细节提醒（`src/core/rag/search.ts`）**：
> 当前 `pgFloatChunkRetriever.fetchCandidates` 在传入 `filter.cityId` 时执行严格等值过滤 `where: { sceneId, cityId: filter.cityId }`。因此：
> - 私有化客户的专属文档（哪怕是“门店介绍/佣金规则”这类通用内容），在 frontmatter 中**必须写明其经营的 `cityId`**（如 `cityId: beihai`），才能被自动召回；
> - 若未来有跨多城私有化客户需要写一篇全城通用的 `cityId: null` 文档，只需在 [src/core/rag/search.ts](../src/core/rag/search.ts) 将条件微调为 `OR: [{ cityId: filter.cityId }, { cityId: null }]` 即可。

### 4.2 租户清单（部署注册表）设计

将租户元数据（不含密码，密码留在 ECS/CI 的 env 或密钥管理中）抽象为一份极简声明式清单 `deploy/tenants.json`（等签下首个私有化客户时创建）：

```json
{
  "tenants": [
    {
      "id": "saas",
      "mode": "saas",
      "dbUrlEnv": "DATABASE_URL_SAAS",
      "cities": ["*"],
      "privateKnowledgeDir": null
    },
    {
      "id": "beihai-haiyun",
      "mode": "private",
      "dbUrlEnv": "DATABASE_URL_TENANT_BEIHAI_HAIYUN",
      "cities": ["beihai"],
      "privateKnowledgeDir": "tenants/beihai-haiyun/knowledge",
      "ossProviderPrefix": "provider-beihai-haiyun"
    }
  ]
}
```

### 4.3 「一次算向量、多库分发」如何零重复调用 Embedding

查看 [src/core/rag/ingest.ts](../src/core/rag/ingest.ts) 可知，`ingestKnowledgeDoc` 已自带两项绝佳扩展点：
1. 确定性 `contentHash`：对 `title + cityId + districtId + communityId + category + tags + content` 做 SHA-256，内容未变直接跳过；
2. 可注入 `embedder?: KnowledgeEmbedder`：支持传入自定义向量函数。

因此，未来落地多库扇出脚本（`scripts/tenant-sync.ts`）时，只需在进程内存中建一个 `Map<string, number[][]>`（以切片文本或 `contentHash` 为 key）：
- 同步第 1 个库（通常是 `db_saas`，覆盖全量激活城市）时，正常调一次百炼 `text-embedding-v3` 计算新变更文档的向量并写入内存缓存（也可直接读取 `db_saas` 中已算好的 `KnowledgeChunk.embedding`）；
- 同步后续第 2..N 个私有化库时，按该租户的 `cities` 白名单只同步对应城市的 `data/geo/<city>.json` 与 `knowledge/rental/<city>/*.md`，注入缓存版 `embedder` 直接复用向量——**公共文档 Embedding API 消耗永远只算 1 次**；
- 再扫描该租户的 `privateKnowledgeDir`，以 `private/<tenantId>/...` 前缀单独入库其私有 RAG。

### 4.4 后续签下首个私有化客户时需补齐的 2 处轻量脚本（供落地对照）

当前暂不改代码，等真正签约第 1 家私有化客户时，只需补 2 个小改动：
1. **`scripts/kb-sync.ts` 增加两个可选参数**：
   - `--city <cityId>`（可多次传）：仅同步指定城市的公共知识库，避免把其他城市文档写入单城私有库；
   - `--extra-dir <dir> --slug-prefix private/<tenantId>`：叠加同步私有化客户的专属 RAG 目录；
   - 支持导出/注入预计算向量缓存文件（或在 `tenant-sync.ts` 中直接复用 `ingestKnowledgeDoc` + 内存缓存）。
2. **新增 `scripts/tenant-sync.ts`**：读取 `deploy/tenants.json`，逐库按需执行 `prisma migrate deploy` → 按城市 `geo:sync` → 公共 RAG 同步（复用向量）→ 私有 RAG 同步，全部幂等可重跑。

---

## 五、2C4G ECS + 2C4G RDS 单机多容器容量账本与编排规范

### 5.1 2C4G ECS 内存与容器上限预算

一台 **2核 4G（约 3.8 GB 可用内存）** 的 ECS 上，**千万不要**给每个私有化部署都配独立的 `nginx` 和 `cron`。必须采用 **“1 个共用 nginx + 1 个共用 cron + N 个 Next.js 应用容器”**：

| 容器 | 数量 | 稳态内存 | `mem_limit` 建议 | 说明 |
|---|---:|---:|---:|---|
| 宿主机 OS + Dockerd | — | ~350–450 MB | — | 建议额外挂载 **2–4 GB swap** 兜底瞬时内存尖峰 |
| 共用 `nginx` | 1 | ~40–60 MB | `128m` | 按 `server_name` 路由到 `web-saas:3000` / `web-tenant-a:3000` |
| 共用 `cron` | 1 | ~10–20 MB | `64m` | 单个容器每分钟循环调用全部应用容器的 `/api/cron/tick` |
| `web-saas`（中小 SaaS） | 1 | ~400–700 MB | `1024m` | 流量最高，预留最多内存 |
| `web-tenant-*`（私有化） | 2–4 | ~300–450 MB / 个 | `640m` / 个 | 客户体量较小，低并发下占用稳定 |
| **合计（1 SaaS + 3 私有化）** | **6 容器** | **~1.8–2.6 GB** | **总上限 ~3.1 GB** | **2C4G 安全甜点区** |

**扩容红线（触发即升级，不要硬塞）**：
- 应用容器总数达到 **5 个**（1 SaaS + 4 私有化），或持续内存利用率 > 75%、容器出现 OOMKill / 频繁 swap；
- 升级路径：先原地升级 ECS 到 **4C8G**（可稳跑 ~8–10 个容器）；再往后将「中小 SaaS」与「私有化集群」拆到两台 ECS，共用同一 RDS 或按大客户独立 RDS。

### 5.2 2C4G RDS PostgreSQL 连接数与资源账本

- 当前 [src/core/db.ts](../src/core/db.ts) 使用 `@prisma/adapter-pg` 默认连接池（单 Node 进程默认 `max = 10` 连接）。
- **连接数估算**：5 个应用容器 × 10 连接 + 运维迁移临时连接 ≈ **55–65 个峰值连接**；阿里云 RDS PG 2C4G 通常提供 **400–800 `max_connections`**，连接数极度充裕。
- 若未来单机扩至 10+ 容器，可在 `DATABASE_URL` 连接串或 `src/core/db.ts` 中为低频私有化容器显式设置 `max = 5`（如 `PG_POOL_MAX=5`）。
- **强制全局参数**：RDS 实例参数 `TimeZone = UTC`（所有新建 Database 自动继承 UTC，确保 `/api/health` 通过与预约时段不偏移）。

### 5.3 单机多容器 `docker-compose` 编排参考（签约首个私有化客户时启用）

每个应用容器使用**完全相同的 ACR 镜像**（`APP_IMAGE`），差异只在各自的 `.env.<tenant>` 文件（`DATABASE_URL`、`APP_BASE_URL`、微信/百炼/RAM 凭据与 `CRON_SECRET`）：

```yaml
# 示意片段：共用 1 个 nginx + 1 个 cron，应用容器按租户横向增删
services:
  web-saas:
    image: ${APP_IMAGE}
    env_file: .env.saas
    mem_limit: 1024m
    expose: ["3000"]
    restart: always

  web-tenant-a:
    image: ${APP_IMAGE}
    env_file: .env.tenant-a
    mem_limit: 640m
    expose: ["3000"]
    restart: always

  cron:
    image: ${CRON_IMAGE}
    env_file: .env.cron   # 集中存放 CRON_SECRET_SAAS / CRON_SECRET_TENANT_A 等
    mem_limit: 64m
    restart: always
    command:
      - sh
      - -c
      - |
        while true; do
          wget -q -T 120 --header="Authorization: Bearer $$CRON_SECRET_SAAS" -O - http://web-saas:3000/api/cron/tick >/dev/null || echo "saas tick failed"
          wget -q -T 120 --header="Authorization: Bearer $$CRON_SECRET_TENANT_A" -O - http://web-tenant-a:3000/api/cron/tick >/dev/null || echo "tenant-a tick failed"
          sleep 60
        done
```

共用 `nginx` 只需在 `deploy/nginx/conf.d/` 下按租户放独立 `.conf` 文件（`saas.conf`、`tenant-a.conf`），各自绑定域名证书并 `proxy_pass http://web-tenant-a:3000;`（同样拦截 `/api/cron/` 并关闭 `/api/chat` 缓冲）。

---

## 六、数据库与 OSS 安全隔离落地清单

### 6.1 SaaS 客户 vs 私有化客户的 RDS 账号隔离与未来 RLS 预留

先明确最容易混淆的边界：**中小 SaaS 商户并不是一人一个 Schema 或一人一个 RDS 账号**，两类客户的隔离层级如下：

| 维度 | 中小 SaaS 客户（所有年费中介商户） | 私有化部署客户（大客户/独立品牌） |
|---|---|---|
| **应用容器** | 全部 SaaS 商户共用 1 个 `web-saas` 容器 | 每客户独立 1 个 `web-tenant-x` 容器 |
| **RDS Database** | 全部 SaaS 商户共用 1 个 `db_saas` | 每客户独立 1 个 `db_tenant_x` |
| **RDS 登录账号** | 共享运行时账号 `role_saas_app`（与迁移账号 `role_saas_migrate` 分离） | 每客户独立账号 `role_tenant_x`，跨库零权限 |
| **租户隔离机制** | 应用层强隔离（`providerId` + `assertProviderAccess` + `scopeKey` + 审计日志）+ **未来可无痛叠加 PostgreSQL RLS 行级安全兜底** | 物理数据库级完全隔离，彼此连 `CONNECT` 权限都没有 |
| **为何 SaaS 不按商户建 Schema/账号** | 单 Node 进程对应单 Prisma 连接池；若 50 个商户 50 个账号，按请求切连接池会打爆 RDS 连接数和内存 | 私有化客户数量少（单机 2–4 家），每容器独立连自己库最稳、将来可 `pg_dump` 整库迁走 |

#### A. SaaS 库（`db_saas`）初始化模板（为未来开启 PostgreSQL RLS 提前留好双角色）

> **关键前置**：PostgreSQL 中，**表的所有者（owner）和 `BYPASSRLS` 角色默认会绕过 RLS**。如果第一天建库就把「迁移/建表账号」和「应用运行时账号」分开，未来想加 RLS 兜底时无需重做权限迁移。

```sql
-- 1. 建两个角色：迁移账号（表 owner） + 运行时账号（NOBYPASSRLS，受 RLS 约束）
CREATE ROLE role_saas_migrate WITH LOGIN PASSWORD '<迁移强密码>' NOSUPERUSER NOCREATEDB NOCREATEROLE;
CREATE ROLE role_saas_app     WITH LOGIN PASSWORD '<运行强密码>' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;

-- 2. 建库并封锁 PUBLIC
CREATE DATABASE db_saas OWNER role_saas_migrate ENCODING 'UTF8';
REVOKE ALL ON DATABASE db_saas FROM PUBLIC;
GRANT CONNECT ON DATABASE db_saas TO role_saas_migrate, role_saas_app;

-- 3. 切入 db_saas 预装 btree_gist、设 UTC，并授权运行时账号仅读写数据（不可 DDL）
\c db_saas
CREATE EXTENSION IF NOT EXISTS btree_gist;
ALTER DATABASE db_saas SET timezone TO 'UTC';
GRANT USAGE ON SCHEMA public TO role_saas_app;
ALTER DEFAULT PRIVILEGES FOR ROLE role_saas_migrate IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO role_saas_app;
ALTER DEFAULT PRIVILEGES FOR ROLE role_saas_migrate IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO role_saas_app;
```

- **未来开启 RLS 的演进方式**：在核心租户表（`Property`、`PropertyOrder`、`ViewingStaff`、`RentalListingDraft`、`RentalBlock` 等）执行 `ALTER TABLE ... ENABLE ROW LEVEL SECURITY;`，加策略 `providerId = current_setting('app.provider_id', true)`（聚合态或系统任务通过 `app.bypass_tenant = 'on'` 显式放行），应用层在事务内通过 `SELECT set_config('app.provider_id', $1, true)` 注入当前租户，即可防止代码漏写 `where providerId` 导致串库。

#### B. 私有化库（`db_tenant_x`）初始化模板

每新增一个私有化客户，使用 RDS 高权限账号执行一次：

```sql
-- 1. 创建独立登录角色（无建库、无超级权限）
CREATE ROLE role_tenant_a WITH LOGIN PASSWORD '<强随机密码>' NOSUPERUSER NOCREATEDB NOCREATEROLE;

-- 2. 创建独立数据库并移交 owner
CREATE DATABASE db_tenant_a OWNER role_tenant_a ENCODING 'UTF8';

-- 3. 撤销 PUBLIC 连接权限，确保其他租户账号与 role_saas_* 完全无法连入本库
REVOKE ALL ON DATABASE db_tenant_a FROM PUBLIC;
GRANT CONNECT ON DATABASE db_tenant_a TO role_tenant_a;

-- 4. 切入 db_tenant_a 预装 btree_gist（避免普通账号无权限创建扩展）
\c db_tenant_a
CREATE EXTENSION IF NOT EXISTS btree_gist;
ALTER DATABASE db_tenant_a SET timezone TO 'UTC';
```

> **重要提醒**：阿里云 RDS PostgreSQL 中，普通低权限账号有时无法自己执行 `CREATE EXTENSION btree_gist`。在开库阶段用高权限账号提前跑 `CREATE EXTENSION IF NOT EXISTS btree_gist;`，之后普通账号执行 `prisma migrate deploy` 里的 `CREATE EXTENSION IF NOT EXISTS btree_gist;` 就能平滑通过。

### 6.2 OSS 租户级 RAM 最小权限策略模板

平台共用 `rental-agent` 桶时，为每个私有化容器签发**独立 RAM 子账号**，并将其商户 ID 约定统一前缀（如 `provider-beihai-haiyun` 或 `tenant-a-*`）：

```json
{
  "Version": "1",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["oss:PutObject", "oss:GetObject"],
      "Resource": [
        "acs:oss:*:*:rental-agent/providers/provider-beihai-haiyun/*"
      ]
    }
  ]
}
```

- **权限边界**：`tenant-a` 的 RAM 账号**绝对不能**读写 `shared/*` 或其他租户的 `providers/*`；
- **共享小区封面**：仍由桶级 Bucket Policy 匿名放行 `shared/*` 与 `providers/*/posters/*`，因此所有私有化前端通过 `IMAGE_BASE_URL` 都能正常展示平台维护的标准小区封面图；
- **平台运维专用 RAM 账号**：单独拥有 `shared/*` 写权限，仅在平台新增小区封面时使用。

---

## 七、长期运维 SOP（好维护的核心套路）

### 场景 1：新增一个城市或新小区（SaaS + 私有化共享）
1. 在 Git 新增或更新 `data/geo/<cityId>.json`（如需小区封面，上传至 OSS `shared/communities/<communityId>.jpg`）。
2. 如同步有公共攻略，新增/更新 `knowledge/rental/<cityId>/*.md`。
3. 本地或 CI 执行 `--dry-run` 校验无跨城 ID 冲突后合入 `main`。
4. 触发扇出同步：自动写入 `db_saas` 及 `tenants.json` 中声明了该 `<cityId>` 的所有私有化库（**一次算向量、按城精准落库**）。

### 场景 2：新增一家私有化部署客户（标准 10 分钟开店）
1. **开库**：按 6.1 节在 RDS 创建 `db_tenant_x` + `role_tenant_x` + `btree_gist` + `UTC`。
2. **开 RAM**：按 6.2 节建最小权限子账号，限定 `providers/<prefix>/*`。
3. **配环境**：创建 `.env.tenant-x` 与 `deploy/nginx/conf.d/tenant-x.conf`，配置域名证书与 OSS CORS 白名单。
4. **初始化数据**：执行迁移 `prisma migrate deploy` → 仅同步该客户经营城市的 `geo:sync` 与公共 `kb:sync` → 如有专属话术，叠加同步 `private/<tenantId>/...` → 用 `rental:merchant:create` 生成店长绑定链接。
5. **注册上线**：在 `docker-compose.yml` 加入 `web-tenant-x` 并在共用 `cron` 加一行 `tick`，`docker compose up -d --no-build` 生效。

### 场景 3：更新某私有化客户的专属 RAG
1. 修改 `tenants/<tenantId>/knowledge/rental/<cityId>/<doc>.md`（确保 frontmatter 含 `cityId`）。
2. 仅对该客户库执行 `private/<tenantId>` 目录的幂等同步（只重算变更文档的向量，不影响 SaaS 或其他私有化库，也不影响公共文档）。

### 场景 4：某私有化客户做大，迁出到独立服务器 / 独立 RDS
1. `pg_dump -Fc db_tenant_x` 导出整库（天然包含地理主表、公共 RAG、私有 RAG、房源与订单，零外部依赖）。
2. 用 `ossutil` 按前缀 `providers/<prefix>/*` + 所需城市的 `shared/communities/*` 复制到客户独立 OSS 桶。
3. 在客户新 ECS 上直接用同一份 `APP_IMAGE` + 新 `.env` 启动，零代码改动完成平滑迁出。

---

## 八、多城市定位差异化设计（城市画像 + 分定位 RAG 模板 + UI 指标显隐）

不同城市的买房/租房核心决策维度完全不同，不能用一套「乳山银滩海景过冬」模板硬套所有城市。采用 **「城市画像配置（`cityProfile`）+ 分定位 RAG 写作模板 + UI 指标按城显隐」** 三件套，无需把 `Community` 改成复杂的动态 EAV 表。

### 8.1 三类典型城市定位对照

| 城市示例 | 定位类型（`archetype`） | 核心客户关切（RAG 重点维度） | 默认快捷提问示例 | UI 指标显隐 |
|---|---|---|---|---|
| **乳山银滩** | `coastal_resort`（海景避暑/过冬） | 距海距离、市政集中供暖、夏冬淡旺季空置率、早市/医院、是否适合先租后买 | 对比热销海景房 / 对比过冬供暖好房 / 按月短租体验 | `showBeachDistance: true`<br>`showCentralHeating: true` |
| **西双版纳** | `tropical_winter_resort`（热带避寒旅居） | 冬季均温与雨季潮湿度、告庄/江北/万达片区差异、夜市与菜场、物业绿化与蚊虫防潮、机场/高铁接驳、旺季（11–3 月）租售比 | 对比避寒旅居两居 / 告庄 vs 万达片区怎么选 / 冬季长租推荐 | `showBeachDistance: false`<br>`showCentralHeating: false` |
| **太仓浏河** | `daily_retirement`（近沪日常养老/常住） | **沪太通勤**（到上海嘉定/地铁 7/11 号线公交耗时）、三甲/二级医院与医保异地结算、菜场/商超步行距离、电梯无障碍、物业口碑与入住率、江景/湿冷防潮 | 对比近上海公交养老房 / 查医院菜场步行配套 / 电梯南北通透两居 | `showBeachDistance: false`<br>`showCentralHeating: false` |

### 8.2 `data/geo/<cityId>.json` 城市画像扩展示意（上线第 2 城时落地）

在 `data/geo/<cityId>.json` 的 `city` 节点预留轻量 `profile` 配置（后续可落 `City.profile Json?` 或按 `cityId` 读静态配置）：

```json
{
  "city": {
    "id": "taicang-liuhe",
    "name": "太仓浏河",
    "active": true,
    "profile": {
      "archetype": "daily_retirement",
      "positioning": "紧邻上海嘉定/宝山的江畔宜居养老与常住小镇，客户最关心沪太通勤、医疗医保、电梯菜场与物业常住率",
      "showBeachDistance": false,
      "showCentralHeating": false,
      "fallbackSuggestions": [
        "对比近沪通勤养老两居",
        "只看有实拍视频",
        "查医院和菜场步行配套",
        "对比电梯南北通透好房"
      ]
    }
  }
}
```

### 8.3 分定位 RAG 知识库目录与文档拆分规范

每个城市在 `knowledge/rental/<cityId>/` 下按 **「1 篇总览 + N 篇片区 + 1 篇小区横评 + 1 篇避坑/政策」** 组织，并按城市定位套用不同写作清单：

- **旅居避寒型（如 `knowledge/rental/banna/`）**：
  - `overview.md`：旱季/雨季气候、机场/中老铁路高铁、冬夏物价与人气波动；
  - `district-*.md`：告庄（旅游热闹/民宿多）vs 融创/万达（配套全/常住舒适）vs 嘎洒（近机场/温泉康养）；
  - `communities.md`：小区交付年代、防潮通风、泳池物业费、楼栋朝向日晒；
  - `pitfalls.md`：旅居“只看淡季不看旺季”、公寓与住宅产权/水电差异、托管坑点。
- **日常养老/近沪常住型（如 `knowledge/rental/taicang-liuhe/`）**：
  - `overview.md`：沪太公交/自驾耗时、太仓医保与上海异地就医备案、江边冬季防风防潮；
  - `district-*.md`：浏河古镇老城（菜场医院步行可达）vs 滨江新城/恒大板块（次新电梯盘、需看公交频次）；
  - `communities.md`：常住入住率、电梯配比、物业响应、周边药店/社区卫生院/菜场距离；
  - `pitfalls.md`：次新盘空置率核实、无电梯步梯折价、上海退休老人落户/子女探望停车问题。

### 8.4 开第 2 个非海景城市前需同步脱耦的 4 处代码位点

核对现有代码，后续开西双版纳或太仓浏河前，只需微调以下 4 处硬编码，读取 `cityProfile` 即可：
1. [src/scenes/rental/ui/PropertyCards.tsx](../src/scenes/rental/ui/PropertyCards.tsx) 与 [src/scenes/rental/domain/community.ts](../src/scenes/rental/domain/community.ts)：仅在 `showBeachDistance = true` 时展示 `距海约 Xm`，仅在 `showCentralHeating = true` 时展示集中供暖标签；
2. [src/scenes/rental/prompt.ts](../src/scenes/rental/prompt.ts)：将 `RENTAL_FALLBACK_SUGGESTIONS` 与系统提示词中的城市关注重点改为读取 `cityProfile`；
3. [src/scenes/rental/fallback.ts](../src/scenes/rental/fallback.ts)：快捷动作不再写死“冬季集中供暖”，按城市画像映射查询词。

---

## 九、纯文本 RAG 知识库与平台管理员按城日常维护规范

### 9.1 最终决策：对话框只返回精炼 RAG 文本，不挂外部文章/视频链接

为最大化 AI 选房看房助手的**稳定性、转化闭环与私域零导流风险**，明确以下产品边界：
- **对话框与 `knowledge_sources` 来源卡只返回精炼文本答案**，不挂载、不跳转外部公众号文章或视频号卡片（彻底规避死链、微信 WebView 跳回丢失上下文、给第三方导流与大模型拼错 URL 等问题）；
- **商户房源实拍短视频**（≤ 3 分钟 / ≤ 100 MB）仍继续走现有 `providers/{id}/videos/` + CDN A 型鉴权按次播放，这是唯一留在站内播放的视频资产；
- **第三方或平台长视频/深度测评文章**：**不存原视频进 OSS**，仅作为素材来源，由平台管理员提炼为中性客观事实写入各城市的 RAG Markdown。

### 9.2 平台管理员按城市日常维护工作流（基于录屏音频素材）

> **核心原则**：统一以**手机/电脑录屏后提取的纯音频**作为输入素材（不爬链接、不存原视频进 OSS、转写完即删临时音视频），按城市分目录存入 Git `knowledge/rental/<cityId>/`，**无论方案一还是方案二，都保留人工核对 `[待核实]` 后再 `npm run kb:sync` 入库的最后一道闸门**。

#### 方案一 vs 方案二对照表

| 维度 | 方案一：零代码起步（推荐当前使用） | 方案二：半自动 CLI（处理量 ≥ 5 条/周再启用） |
|---|---|---|
| **适用频率** | 每周 < 5 条长视频 | 每周 ≥ 5 条长视频 / 多城批量补库 |
| **素材预处理** | 录屏 → 导出/提取 `.m4a` 或 `.mp3` | 录屏 → 终端 `ffmpeg` 抽单声道小体积 `.mp3` |
| **语音转文字（ASR）** | 通义听悟网页版（免费额度充足） | 复用 [media-ai.ts](../src/core/llm/media-ai.ts) 的 `paraformer-v2` |
| **提炼 Markdown** | 复制固定 Prompt 到百炼/千问网页版生成 | 脚本自动调 `qwen-plus` 套用同一固定 Prompt 输出草稿 |
| **成本 / 依赖** | 零代码开发、几乎零费用 | 需先新增 `scripts/video-to-kb.ts`（规划脚本，尚未创建），按实际 ASR/Token 计费（单条 10 分钟通常 < ¥0.2） |
| **人工审核与入库** | 核对 `[待核实]` → 保存 `.md` → `git` → `npm run kb:sync` | `git diff` 核对 `[待核实]` → `git` → `npm run kb:sync` |
| **单条耗时（10–20 分钟视频）** | 约 3–5 分钟 | 约 1–2 分钟（全自动跑转写与初稿） |

#### 共用第 0 步：从录屏提取纯音频（两条方案通用）

1. 用手机或电脑录屏保存目标长视频为本地文件（如 `record.mp4` / `record.mov`）。
2. 如已安装 `ffmpeg`，执行下面命令抽成 16kHz 单声道低码率 `.mp3`（10 分钟音频仅约 **3.6–5 MB**，上传/转写极快；方案一也可直接用剪映/手机工具“提取音频”）：

```bash
ffmpeg -i record.mp4 -vn -ac 1 -ar 16000 -b:a 48k /tmp/kb_audio.mp3
```

---

#### 方案一：零代码起步（实际操作步骤）

1. **音频转写**：打开**通义听悟网页版** → 上传 `/tmp/kb_audio.mp3`（10 分钟约 1 分钟出全文）→ 导出或复制纯文本口播稿 → **立即删除本地 `record.mp4` 与 `/tmp/kb_audio.mp3`**。
2. **固定 Prompt 提炼**：把口播稿连同下面固定 Prompt 发给千问/任意大模型网页版，生成符合 [kb-sync.ts](../scripts/kb-sync.ts) 规范的 Markdown：

```text
请把下面的看房/片区介绍口播稿，提炼成客观中性的知识库 Markdown，供 AI 选房顾问检索使用。

严格要求：
1. 删除所有博主自我介绍、点赞引导、手机号/微信号、情绪化吹捧、具体房源报价和限时促销。
2. 只保留可长期复用的客观事实：
   - 位置与距离/通勤耗时
   - 气候/朝向/防潮/供暖
   - 物业、电梯、房龄、常住率、停车
   - 医疗/菜场/商超/交通配套
   - 客观优缺点与避坑提醒
3. 如果口播里某个数字或说法不够确定（如“听说明年通地铁”“大概五分钟”），在句尾标上 `[待核实]`。
4. 按下面格式输出，每个 `##` 小节控制在 150–300 字（方便切片检索）：

---
cityId: <如 taicang-liuhe 或 banna>
districtId: <可选，片区ID>
communityId: <可选，小区ID>
title: <客观标题>
category: guide
tags: <逗号分隔的4-6个关键词>
---

## 小节标题
...
```

3. **人工核对 + 入库**：
   - 全局搜索 `[待核实]`，逐条核实或直接删除不确定说法，并补齐准确的 `cityId / districtId / communityId`；
   - 保存为 `knowledge/rental/<cityId>/<slug>.md` 并提交 Git；
   - 执行 `npm run kb:sync`（自动按 `contentHash` 增量切片与算向量，未变文档零开销跳过；多租户阶段再按扇出脚本同步至 SaaS 及对应私有化库）。

---

#### 方案二：半自动 CLI（实际操作流程，每周 ≥ 5 条时补齐脚本）

> 说明：以下 `scripts/video-to-kb.ts` 与 `kb:from-audio` 为**待按需新增的规划脚本（当前仓库尚未创建）**，复用项目现有的 `transcribeAudioUrl`（`paraformer-v2`）与 `qwen-plus`，与方案一产出完全一致的 Markdown 格式。

1. **执行一条命令生成草稿**（传入共用第 0 步提取的 `/tmp/kb_audio.mp3`）：

```bash
npm run kb:from-audio -- /tmp/kb_audio.mp3 \
  --city taicang-liuhe \
  --out knowledge/rental/taicang-liuhe/draft-liuhe-compare.md
```

2. **脚本内部自动执行的 4 步**：
   - 上传 `/tmp/kb_audio.mp3` 至 OSS 私有临时前缀 `tmp/kb-asr/`（OSS 生命周期设 **1 天自动删除** 兜底）；
   - 生成短时效签名 URL 调用 `transcribeAudioUrl`（`paraformer-v2`）拿到全文口播稿；
   - 调 `qwen-plus` 套用与方案一**完全相同的固定 Prompt**，输出 Markdown **草稿文件**到 `--out` 指定路径；
   - 立即清理 OSS 临时音频并提示删除本地 `record.mp4` / `/tmp/kb_audio.mp3`。
3. **人工核对 + 入库（与方案一完全一致）**：
   - 用 `git diff` 检查草稿并搜完所有 `[待核实]`，补齐准确 `districtId / communityId` 后提交 Git；
   - 执行 `npm run kb:sync` 正式增量入库（**脚本绝不自动直写生产数据库**）。

### 9.3 文档规范与字段约定（零破坏兼容现有 `kb:sync`）

每条知识文档按 **`cityId` → `districtId` → `communityId`** 粒度拆小，每个 `##` 小节控制在 **150–300 字**（匹配 `splitMarkdown` 切片粒度），`tags` 写 4–6 个客户常搜词：

```markdown
---
cityId: taicang-liuhe
districtId: dist-liuhe-binjiang
communityId: comm-example
title: 浏河古镇 vs 滨江新城养老小区横向对比
category: comparison
tags: 养老,沪太通勤,医院,菜场,小区对比
updatedAt: 2027-01-01
sourceNote: 内部留痕：2026-12 实地踩盘 + 公开视频口播提炼（不向客户展示）
---

## 选片区核心取舍：步行便利 vs 次新电梯环境
浏河老城片区步行 5–10 分钟即可到达农贸市场与浏河人民医院，常住烟火气浓，但房龄普遍在 10–15 年以上；滨江新城以次新电梯高层为主、绿化好、近江堤，适合看重居住品质且能接受公交或自驾买菜的退休家庭。
```

### 9.4 内容入库「四不写」与保鲜机制

为防止脏数据污染 RAG 导致 AI 自信地报出错误结论，管理员审校时坚持：
1. **不写具体房价/租金与促销话术**：价格会变，统一以房源表实时计算为准；
2. **不写博主个人观点/情绪吹捧与联系方式**：只留可验证的客观事实（距离、通勤、供暖、防潮、房龄、电梯、医院/菜场、优缺点、避坑点）；
3. **不写未核实的口头猜测**：如“听说明年通地铁”一律删掉或核实后再写；
4. **按季巡检高变动信息**：公交线路、供暖政策、医院搬迁、物业口碑变化时，直接修改对应 `.md` 并重跑 `npm run kb:sync`——[ingest.ts](../src/core/rag/ingest.ts) 会按 `contentHash` 仅重算变更文档，其余未变文档零开销跳过。

### 9.5 未来管理员增改效率演进（何时再做后台？）

- **当前 1–5 个城市**：Git Markdown + `kb:sync`（最稳、可回滚、有完整 `git diff` 审计、零后台开发成本）。
- **未来 ≥ 10 个城市或有非技术运营专员日常录入时**：再加一个仅平台超管可见的极简录入页（表单选城市/片区/小区 → 粘贴文本 → 自动预览切片与 `[待核实]` → 一键落库并触发向量化），底层依然复用同一套 `ingestKnowledgeDoc` 与 `cityId / districtId / communityId` 隔离规范。

---

## 十、向量检索演进策略（PG `Float[]` → 同实例 RDS `pgvector`）

当前继续维持 **PostgreSQL `Float[]` + Node.js 内存余弦重排**（[search.ts](../src/core/rag/search.ts) 中 `pgFloatChunkRetriever`），不引入独立向量数据库。因为查询前已按 `sceneId + cityId` 做 SQL 预过滤，512 维向量单条约 **4 KB**，单城 500 条切片（约 2 MB）扫描耗时 **< 2 ms**，在 2C4G ECS + 2C4G RDS 下完全没有瓶颈。

### 10.1 升级触发阈值

| 阶段 | 触发条件（满足任意一条即可升级） | 目标方案 | 改动量 |
|---|---|---|---|
| **当前阶段** | 单城市 `KnowledgeChunk` < **3,000–5,000 条**，且单城市在架 `Property` < **3,000 套** | **维持现有 PG `Float[]`** | 0（继续保持） |
| **第一级升级（大概率长期够用）** | • 单城市切片 **> 5,000–10,000 条**（或单城在架房源 **> 3,000–5,000 套**）<br>• 并发 RAG 查询时 `web` 容器内存明显飙升（`Float[]` 每次把向量全拉进 Node 内存）<br>• 检索 P95 耗时持续 **> 150–200 ms** | **同实例 RDS 开启 `pgvector` + HNSW 索引**（无需新增服务器） | **很低**：仅替换 `ChunkRetriever` 实现，业务层零改动 |
| **第二级升级（通常用不到）** | • 百万级切片/房源<br>• 高并发跨城全量检索（向量检索 QPS 持续 > 100） | 独立向量库（Qdrant / Milvus / 阿里云 DashVector） | 中（新增运维与同步一致性成本） |

### 10.2 一套 RDS + 一套 RAG 同时支撑 SaaS 与私有化

- **无需拆分向量库或 RAG 微服务**：同一个阿里云 RDS PostgreSQL 16/17 实例开启 `pgvector` 后，即可同时支撑多租户 SaaS 库（`db_saas`）与多个轻量私有化库（`db_tenant_x`）。
- **按库启用扩展**：与 `btree_gist` 相同，在需要启用向量索引的每个 Database 中由高权限账号执行一次 `CREATE EXTENSION IF NOT EXISTS vector;`。
- **始终保持单一 RAG 体系**：SaaS 与私有化共用完全相同的表结构、同一套 `ingestKnowledgeDoc` 入库流程与同一套 `ChunkRetriever` 检索接口。
- **内存提醒**：启用 `pgvector` 的 HNSW 索引后会占用部分 RDS 内存，升级时顺手确认 RDS 实例内存余量即可（必要时升配至 4C8G RDS 或按需调整索引参数）。
