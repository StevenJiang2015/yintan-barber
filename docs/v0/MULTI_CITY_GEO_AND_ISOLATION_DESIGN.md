# 多城市地理主数据初始化与商户隔离设计方案

> 状态：已落地实现（2026-12-23）  
> 适用范围：`src/scenes/rental`（二手房租售与按天租房场景）  
> 核心原则：**零表结构变更、单一事实源、服务端权威城市推导、兼容现有 `seed` 入口**

---

## 1. 背景与现有代码审计结论

当前数据库模型（[prisma/schema.prisma](file:///Users/stevenjiang2020/Projects/yintan-barber/prisma/schema.prisma#L267-L493)）和商户权限体系**已经具备多城市、多商户基础能力**：

- 表结构已就绪：`City → District → Community → Property`，以及 `Provider.cityId`、`KnowledgeDoc.cityId`、`KnowledgeChunk.cityId`。
- 商户登录与租户隔离已就绪：
  - 零密码绑定入口 `POST /api/rental/merchant/bind`（[route.ts](file:///Users/stevenjiang2020/Projects/yintan-barber/src/app/api/rental/merchant/bind/route.ts)）按 `providerId` 绑定成员角色。
  - 商户工作台所有读写接口均通过 `assertProviderAccess` 按 `providerId` 鉴权，**跨城商户之间、同城不同片区商户之间天然隔离**。
  - `Conversation` 私域态 `scopeKey` 已使用 `provider:<providerId>`（不含 `cityId`），聚合态使用 `city:<cityId>`。
  - AI 提示词 [src/scenes/rental/prompt.ts](file:///Users/stevenjiang2020/Projects/yintan-barber/src/scenes/rental/prompt.ts#L53-L55) 已动态使用 `ctx.cityName`；知识库 [scripts/kb-sync.ts](file:///Users/stevenjiang2020/Projects/yintan-barber/scripts/kb-sync.ts#L61-L97) 已支持按 `knowledge/<scene>/<cityId>/*.md` 分城市增量同步。

但上线第二个城市前，代码里仍存在 **6 处具体隐患/缺口**（均无需改表结构）：

| 编号 | 位置 | 现状问题 | 影响 |
| :--- | :--- | :--- | :--- |
| G1 | [src/scenes/rental/index.ts](file:///Users/stevenjiang2020/Projects/yintan-barber/src/scenes/rental/index.ts#L40) / [L117](file:///Users/stevenjiang2020/Projects/yintan-barber/src/scenes/rental/index.ts#L117) | `buildRentalBootstrapData` 与 `loadContext` 直接使用 `scope.cityId \|\| "yintan"` | 外地商户发 `/rental?p=<id>`（不带 `&city=`）时查 `{ cityId: "yintan", providerId }`，**返回 0 套房** |
| G2 | [src/app/api/rental/listings/route.ts](file:///Users/stevenjiang2020/Projects/yintan-barber/src/app/api/rental/listings/route.ts#L33) | `GET /api/rental/listings` 直接使用 `scope.cityId \|\| "yintan"` | 同上，外地商户私域房源库 `/rental/listings?p=<id>` **返回空列表** |
| G3 | [src/app/api/rental/drafts/route.ts](file:///Users/stevenjiang2020/Projects/yintan-barber/src/app/api/rental/drafts/route.ts#L137) | `POST /api/rental/drafts` 写死 `body.cityId \|\| "yintan"`，未读 `Provider.cityId` | 外地商户在工作台录房时草稿落到 `"yintan"`，**拿不到本城小区下拉列表** |
| G4 | [src/scenes/rental/domain/draft-publish.ts](file:///Users/stevenjiang2020/Projects/yintan-barber/src/scenes/rental/domain/draft-publish.ts#L61-L79) & [import.ts](file:///Users/stevenjiang2020/Projects/yintan-barber/src/scenes/rental/domain/import.ts#L231-L246) | `upsertRentalBundleTx` 未校验 `provider.cityId === prop.cityId` 和 `community.districtId === prop.districtId` | 历史草稿或手工 JSON 导入时可能出现“商户城市 ≠ 房源城市”或“小区与片区错配” |
| G5 | [scripts/rental-video-import.ts](file:///Users/stevenjiang2020/Projects/yintan-barber/scripts/rental-video-import.ts#L45) | CLI 未传 `--city` 时默认 `cityId = "yintan"` | 给外地商户批量导入视频时漏传 `--city` 会错写到 `"yintan"` |
| G6 | [src/scenes/rental/index.ts](file:///Users/stevenjiang2020/Projects/yintan-barber/src/scenes/rental/index.ts#L78) / [L131](file:///Users/stevenjiang2020/Projects/yintan-barber/src/scenes/rental/index.ts#L131) & [discovery.ts](file:///Users/stevenjiang2020/Projects/yintan-barber/src/scenes/rental/domain/discovery.ts#L637) | 查不到城市记录时硬编码回退 `"乳山银滩"` | 非银滩城市在未初始化或异常时会错误露出“乳山银滩” |

---

## 2. 已确认的核心设计决策

1. **多城市主数据初始化与维护方式**：按城市拆分 JSON 文件（`data/geo/<cityId>.json`）+ 幂等同步 CLI（`npm run geo:sync`），Git 版本化管理。开新城加一个文件跑一次命令即可。
2. **跨城与同城多片区商户隔离粒度**：
   - 商户**只强绑定 `cityId`（城市级）**，不强绑定 `districtId`。
   - **跨城隔离**：由服务端权威 `Provider.cityId` 强约束，不信任前端或 URL 传入的 `city`。
   - **同城隔离**：同城不同片区的商户依靠 `providerId` 彼此强隔离；同一家店允许跨片区发布本城任意小区房源（`districtId` 由所选小区自动带出）。
   - **聚合态**：`/rental?city=<cityId>`（无 `?p=`）展示该城所有 `ACTIVE` 商户的在架房源，用户按片区筛选。
3. **新小区录入与新商户开通**：
   - 小区主表统一由平台通过 `data/geo/<cityId>.json` + `npm run geo:sync` 维护（避免商户手填造成“海景花园 / 海景花苑”类重名脏数据）。
   - 补充一键开店 CLI `npm run rental:merchant:create`，自动校验 `cityId`、创建 `Provider`（可指定套餐与到期日），并直接打印 **7 天店长零密码绑定链接** 与 **私域 H5 链接**。

---

## 3. 原有两处 `seed` 初始化的兼容与处理方案

当前仓库共有两处 `seed` 文件：

| 文件 | 命令 | 当前职责 | 本方案处理方式 |
| :--- | :--- | :--- | :--- |
| [prisma/seed.ts](file:///Users/stevenjiang2020/Projects/yintan-barber/prisma/seed.ts) | `npm run db:seed` | 旧理发预约演示场景（1 家店、1 理发师、5 服务、21 款发型） | **完全不修改**，与多城市房产体系零耦合 |
| [prisma/seed-rental.ts](file:///Users/stevenjiang2020/Projects/yintan-barber/prisma/seed-rental.ts) | `npm run db:seed:rental` | **混装了两类数据**：① 银滩 `City / District / Community` 主数据（第 21–152 行）；② 2 家演示商户 + 2 名顾问 + 6 套演示房源（第 154–662 行） | **解耦主数据，保留命令向后兼容** |

### `prisma/seed-rental.ts` 的具体改造（单一事实源 + 零破坏）

1. **提取主数据**：将 [prisma/seed-rental.ts](file:///Users/stevenjiang2020/Projects/yintan-barber/prisma/seed-rental.ts#L21-L152) 中现有的银滩城市、3 个片区、**全部 6 个标准小区**（`comm-haijing-huayuan`、`comm-yangguang-haian`、`comm-weilan-wan`、`comm-yuehai-gongguan`、`comm-shanshui-jiayuan`、`comm-shenlan-xiaochen`）**原封不动（保留所有既有 ID）**提取到 `data/geo/yintan.json`。
2. **共享同步函数**：把 JSON 读取、Zod 校验与事务内幂等 `upsert` 抽成可复用模块 `src/scenes/rental/domain/geo-sync.ts`（同时被 CLI `scripts/geo-sync.ts` 与 `prisma/seed-rental.ts` 调用）。
3. **保留演示脚本入口**：`prisma/seed-rental.ts` 删除硬编码的 `districts` / `communities` 数组，改为直接调用 `syncGeoFile("data/geo/yintan.json")`，然后继续执行原有的 2 家演示商户、2 名顾问和 6 套房源 `upsert`。

### 兼容性与收益保证

- **已有数据库零断裂**：所有 `yintan`、`dist-yintan-*`、`comm-*` 主键 ID 与当前数据库 100% 一致，只做 `upsert`，**绝不执行 `delete`**，不会影响已有房源、草稿或订单外键。
- **本地开发/演示零变化**：跑 `npm run db:seed:rental` 仍然一次性准备好银滩地理主数据 + 演示商户 + 演示房源。
- **生产部署彻底干净**：生产环境与开新城**只跑 `npm run geo:sync`**，不会把银滩的 2 家演示商户和 6 套假房源误写入生产库。
- **后续维护单一事实源**：给银滩加新小区（例如“某新盘”）只需改 `data/geo/yintan.json` 一处，再也不用在 `seed-rental.ts` 里双写。

---

## 4. 详细设计与实现说明

### 4.1 地理主数据 JSON 规范：`data/geo/<cityId>.json`

字段与 [prisma/schema.prisma](file:///Users/stevenjiang2020/Projects/yintan-barber/prisma/schema.prisma#L448-L493) 的 `City` / `District` / `Community` 完全一一对应：

```json
{
  "city": {
    "id": "yintan",
    "name": "乳山银滩",
    "active": true
  },
  "districts": [
    {
      "id": "dist-yintan-west",
      "name": "银滩西区",
      "summary": "常住人口最密、早市与银滩医院集中、核心小区通市政集中供暖，适合带老人过冬与长住",
      "tags": ["集中供暖", "早市便利", "医院近", "冬季常住"],
      "sort": 1
    }
  ],
  "communities": [
    {
      "id": "comm-haijing-huayuan",
      "districtId": "dist-yintan-west",
      "name": "海景花园",
      "aliases": ["银滩海景花园", "西区海景花园"],
      "lat": 36.7912,
      "lng": 121.6285,
      "hasCentralHeating": true,
      "beachDistanceM": 450,
      "buildYear": 2016,
      "elevatorNote": "小高层全电梯入户，无障碍坡道完善",
      "coverPosterKey": "https://images.unsplash.com/photo-1502672260266-1c1ef2d93688?auto=format&fit=crop&w=750&q=80",
      "tags": ["市政集中供暖", "电梯小高层", "步行5分钟早市", "近医院", "适合老人过冬"]
    }
  ]
}
```

> 说明：`cityId` 仅写在顶层 `city.id` 中，由同步器统一注入 `districts[].cityId` 和 `communities[].cityId`，避免重复填写和写错归属。`sharedMedia` 缺省保持现有值（不在 JSON 未填写时覆盖库中已有值）。

### 4.2 地理同步模块与 CLI：`geo-sync`

- **核心模块**：`src/scenes/rental/domain/geo-sync.ts`
  - 使用 Zod 校验结构与字段范围：
    - `city.id`：小写字母/数字/连字符，长度 1–32，**必须与文件名 `<cityId>.json` 一致**（防拷贝错文件误覆盖他城）。
    - `districts[].id` 文件内唯一；`communities[].id` 文件内唯一。
    - 每个 `community.districtId` **必须存在于本文件的 `districts` 中**。
  - **跨文件防冲突校验**：执行 `upsert` 前查询 DB 中同 ID 的 `District` / `Community`，若已存在且属于其他 `cityId`，直接报错中止事务（禁止跨城覆盖）。
  - **事务内幂等 `upsert`**：顺序固定为 `City → District → Community`；支持 `{ dryRun: true }` 仅校验不落库。
  - **不自动删除旧数据**：需要下架城市时，将 JSON 中 `city.active` 改为 `false` 重跑即可。
- **CLI 入口**：`scripts/geo-sync.ts`（`package.json` 新增 `"geo:sync": "tsx scripts/geo-sync.ts"`）
  - 同步全量目录：`npm run geo:sync`（按文件名排序扫描 `data/geo/*.json`）
  - 仅同步单城：`npm run geo:sync -- data/geo/beihai.json`
  - 仅校验不写库：`npm run geo:sync -- --dry-run`

### 4.3 服务端权威城市推导与隔离修复（零表结构变更）

保持 `resolveRentalScope` 返回的 `scopeKey` 规则不变（私域态仍为 `provider:<id>`，聚合态仍为 `city:<cityId>`），仅在服务端查库时落实**权威城市推导**：

| 文件 | 改动内容 |
| :--- | :--- |
| [src/scenes/rental/index.ts](file:///Users/stevenjiang2020/Projects/yintan-barber/src/scenes/rental/index.ts) | 1. 抽出轻量辅助函数 `resolveEffectiveCity(scope)`：有 `scope.providerId` 且查到 `ACTIVE` 商户时，若 `provider.cityId` 非空，**强制以 `provider.cityId` 作为有效 `cityId`**（覆盖缺省 `"yintan"` 或错误 `?city=`）。<br>2. 在 `buildRentalBootstrapData` 与 `loadContext` 中先解出 `providerRow` 再用有效 `cityId` 查 `city`、`totalProperties`、`discoverProperties`。<br>3. 查不到 `cityRow` 时回退 `{ id: cityId, name: cityId }`，移除 `"乳山银滩"` 硬编码。 |
| [src/app/api/rental/listings/route.ts](file:///Users/stevenjiang2020/Projects/yintan-barber/src/app/api/rental/listings/route.ts) | 在调用 `queryRentalListings` 前，若存在 `scope.providerId`，从 `Provider.cityId` 推导权威 `cityId`（与 `bootstrap` / `loadContext` 保持一致）。 |
| [src/scenes/rental/domain/discovery.ts](file:///Users/stevenjiang2020/Projects/yintan-barber/src/scenes/rental/domain/discovery.ts#L637) | 查不到 `cityRow` 时回退 `{ id: params.cityId, name: params.cityId }`，移除 `"乳山银滩"` 硬编码。 |
| [src/app/api/rental/drafts/route.ts](file:///Users/stevenjiang2020/Projects/yintan-barber/src/app/api/rental/drafts/route.ts#L137) | `POST` 在 `assertProviderAccess` 后查询 `provider.cityId`：<br>• 若 `provider.cityId` 非空且请求未传 `cityId` → 自动写入 `provider.cityId`；<br>• 若请求显式传了 `cityId` 且 `!== provider.cityId` → 返回 `400 bad_city`；<br>• 若 `provider.cityId` 为 `null`（兼容极早历史数据）→ 回退 `body.cityId \|\| DEFAULT_CITY_ID`。 |
| [src/scenes/rental/domain/draft-publish.ts](file:///Users/stevenjiang2020/Projects/yintan-barber/src/scenes/rental/domain/draft-publish.ts#L45-L64) | 事务内锁草稿行后同时读取 `provider.cityId`，若 `provider.cityId && draft.cityId !== provider.cityId`，抛出 `400 bad_city` 拦截跨城发布。 |
| [src/scenes/rental/domain/import.ts](file:///Users/stevenjiang2020/Projects/yintan-barber/src/scenes/rental/domain/import.ts#L231-L246) | `upsertRentalBundleTx` 底层补上两条强校验：<br>1. 若 `provider.cityId && provider.cityId !== prop.cityId` → 报错拦截（禁止商户发外城房源）；<br>2. 若 `community.districtId !== prop.districtId` → 报错拦截（禁止小区与片区错配）。 |
| [scripts/rental-video-import.ts](file:///Users/stevenjiang2020/Projects/yintan-barber/scripts/rental-video-import.ts#L45) | 查出 `provider` 后：<br>• 未传 `--city` 时自动采用 `provider.cityId ?? DEFAULT_CITY_ID`；<br>• 显式传了 `--city` 且与 `provider.cityId` 冲突时直接报错退出。 |

> 说明：以下接口已按 `draft.cityId` 或 `providerId` 正确隔离，**无需改动**：
> - `GET /api/rental/drafts/[id]`（返回的小区下拉列表已限定 `where: { cityId: draft.cityId }`）
> - `PATCH /api/rental/drafts/[id]`（校验小区归属 `draft.cityId`）
> - `GET /api/rental/merchant/properties`、`POST /api/rental/merchant/bind`、`GET /api/rental/merchant/overview`
> - `src/scenes/rental/prompt.ts`（已使用动态 `ctx.cityName`）

### 4.4 新商户一键开店 CLI：`rental:merchant:create`

- **文件**：`scripts/rental-merchant-create.ts`（`package.json` 新增 `"rental:merchant:create": "tsx scripts/rental-merchant-create.ts"`）
- **用法示例**：
  ```bash
  npm run rental:merchant:create -- \
    --id provider-beihai-haiyun \
    --city beihai \
    --name "北海海韵旅居置业" \
    --plan STANDARD \
    --expires 2027-12-31 \
    --phone 13800001111 \
    --staff "张顾问"
  ```
- **执行流程**：
  1. 校验 `--city` 对应 `City` 已存在且 `active = true`（若不存在，提示先执行 `npm run geo:sync -- data/geo/<city>.json`）。
  2. 校验 `--id` 未被占用（避免误覆盖已有商户；若已存在则报错并提示使用 `rental:merchant:link`）。
  3. 事务内创建 `Provider`（`sceneId: "rental"`、`cityId`、`plan`、`planExpiresAt`）以及可选的默认 `ViewingStaff`（传 `--staff` 时创建，营业时间默认 09:00–18:00）。
  4. 调用现有 `signRentalBind(provider.id, "OWNER")` 生成 7 天绑定令牌。
  5. 控制台一次性输出：
     - **店长零密码绑定链接**：`${APP_BASE_URL}/rental?mb=<token>`
     - **商户私域 H5 链接**：`${APP_BASE_URL}/rental?p=<id>` 与 `/rental/listings?p=<id>`（**无需再拼 `&city=`**，服务端自动按 `provider.cityId` 进入本城）
     - **商户工作台入口**：`${APP_BASE_URL}/rental?m=list`
     - 后续提示：如需企微群提醒或永久带参二维码，可继续运行 `npm run rental:merchant:link -- <id> --wecom <url> --qr`。

---

## 5. 不在本次改动范围内的配套项（保持边界清晰）

- **不改 Prisma schema / 不跑数据库迁移**：`RentalListingDraft.cityId` 表级默认值保留 `@default("yintan")` 仅作历史兼容，新逻辑一律由服务端显式写入 `provider.cityId`。
- **不改 `prisma/seed.ts`**（理发场景）。
- **不自动批量搬迁图片**：`data/geo/yintan.json` 沿用现有 `coverPosterKey`（后续切 OSS 时直接复用已有的 `npm run images:migrate-oss`）。
- **不新建平台超管 Web 后台页面**：按当前小微规模，Git 版本化 JSON + CLI 是最稳、改动最小、最不易出错的方案。
- **各城知识库 Markdown 仍由人工维护**：开新城时按需新增 `knowledge/rental/<cityId>/*.md`，执行 `npm run kb:sync`。

---

## 6. 开发实现步骤与验收清单

确认本文档后，按以下 **6 步顺序** 落地代码：

1. **提取地理主数据与同步器**
   - 新增 `data/geo/yintan.json`（完整迁移 `seed-rental.ts` 的 1 城 / 3 片区 / 6 小区，保持全部 ID 不变）。
   - 新增 `src/scenes/rental/domain/geo-sync.ts` 与 `scripts/geo-sync.ts`，在 `package.json` 注册 `geo:sync`。
2. **改造 `prisma/seed-rental.ts`（保持向后兼容）**
   - 删除硬编码的 `districts` / `communities`，改为调用 `syncGeoFile("data/geo/yintan.json")`。
   - 验证重复执行 `npm run geo:sync` 与 `npm run db:seed:rental` 均幂等且不破坏现有数据。
3. **修复服务端权威城市推导与硬编码兜底**
   - 修改 `src/scenes/rental/index.ts`、`src/app/api/rental/listings/route.ts`、`src/scenes/rental/domain/discovery.ts`。
   - 修改 `src/app/api/rental/drafts/route.ts`、`src/scenes/rental/domain/draft-publish.ts`、`src/scenes/rental/domain/import.ts`、`scripts/rental-video-import.ts`。
4. **新增一键开店 CLI**
   - 新增 `scripts/rental-merchant-create.ts`，在 `package.json` 注册 `rental:merchant:create`。
5. **补充自动化测试**
   - 新增/扩展测试覆盖：
     - `geo-sync` Zod 校验（文件名与 `city.id` 不一致、非法 `districtId`、重复 ID、跨城 ID 冲突拦截）与幂等 `upsert`。
     - 私域态 `/rental?p=<beihaiProvider>` 不带 `&city=` 或误传 `&city=yintan` 时，均自动解析为 `"beihai"` 并正确返回本城房源。
     - `POST /api/rental/drafts` 未传 `cityId` 自动继承 `provider.cityId`；误传他城 `cityId` 返回 `400 bad_city`。
     - `upsertRentalBundleTx` 拦截 `provider.cityId !== prop.cityId` 与 `community.districtId !== prop.districtId`。
     - 查无城市记录时不再回退 `"乳山银滩"`。
6. **全量验证**
   - 运行 `npm run typecheck`、`npm run lint`、`LLM_MODE=mock npm test`、`npm run geo:sync -- --dry-run`。

---

## 7. 交付后标准运维 SOP（预览）

- **开通新城市（例如北海 `beihai`）**：
  1. 新建 `data/geo/beihai.json` 并先校验：`npm run geo:sync -- data/geo/beihai.json --dry-run`
  2. 同步入库：`npm run geo:sync -- data/geo/beihai.json`
  3. （可选）新增 `knowledge/rental/beihai/*.md` 并跑 `npm run kb:sync`
- **为已有城市追加新小区**：
  1. 在 `data/geo/<cityId>.json` 的 `communities` 末尾追加记录
  2. 重跑 `npm run geo:sync -- data/geo/<cityId>.json`（幂等，不影响已有房源）
- **开通新商户**：
  1. 跑 `npm run rental:merchant:create -- --id ... --city ... --name ... --plan ... --expires ... --staff ...`
  2. 将输出的店长绑定链接发给客户微信点击完成登录；将 `/rental?p=<id>` 发给客户用于自媒体/朋友圈私域引流
- **本地开发/演示环境初始化**：
  1. 照旧跑 `npm run db:seed:rental`（自动先同步 `data/geo/yintan.json`，再导入银滩演示商户和房源）
