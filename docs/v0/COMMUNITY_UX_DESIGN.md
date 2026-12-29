# 用户侧小区信息利用：功能设计与开发计划（一期增量）

> 状态：**设计已定稿（待第一个 pilot 客户上线支持后与一期增量一并排期开发）**
> 适用范围：主要面向 `rental` 场景用户侧；其中地图导航选择器下沉公共层，同步供 `haircut` 场景 `ShopCard` 共用
> 原则：优先盘活数据库 `Community` 与知识库中**已有但未透出**的高价值字段，零额外运营成本、0-Token 优先、严格遵守私域商户隔离

---

## 1. 已对齐的产品与技术决策

| # | 决策点 | 定稿结论 |
|---|---|---|
| 1 | 功能范围 | 三块高价值能力：① **一键导航去小区**（房源详情卡 + 预约/入住电子凭证卡）；② **房源详情卡「小区档案区」**（展示建成年份、电梯/无障碍说明、配套标签 + 一键看小区攻略）；③ **同小区联动**（详情卡「本小区其他房源」+ 房源库按小区筛选） |
| 2 | 地图唤起方式 | 点击导航图标弹出**轻量底部地图选择器**：高德地图 / 腾讯地图 / 百度地图 + **复制地址**；统一使用 GCJ-02 坐标，无需配置微信 JS-SDK 即可兼容所有主流移动端地图 |
| 3 | 地址与坐标治理 | `Community` 新增可选字段 `address String @default("")`（同步接入 `geo-sync.ts` 与 `data/geo/*.json`）；为空时自动拼装「城市 · 片区 · 小区名」兜底；修正现有 `yintan.json` 中占位坐标；坐标无效（`0, 0` 或越界）时自动隐藏导航跳转，仅保留复制地址 |
| 4 | 电子凭证卡导航时机 | 仅在 `kind = VIEWING && viewingMode = IN_PERSON`（实地看房）或 `kind = STAY`（短租入住），且状态为 `PENDING / CONFIRMED / CHECKED_IN` 时显示「一键导航」；微信视频带看与终态/取消单不显示 |
| 5 | 「小区配套/攻略」交互 | 走 **0-Token 确定性动作**（`community_guide`）：直接查 `Community` 档案与共享知识库 RAG（`searchKnowledge(..., { skipEmbed: true })` 或常规词法+向量检索），秒出结构化简介 + 知识来源卡 + 快捷追问，不消耗 LLM 配额、超限/mock 均可用 |
| 6 | 「本小区其他房源」交互 | 仅当当前作用域内同小区还有 ≥ 1 套其他在架房源时展示计数；点击直接打开 `/rental/listings`（overlay 模式）并自动带上 `communityId` 筛选，便于全览并勾选 2–3 套带回 AI 对比 |
| 7 | 房源库小区筛选规则 | 只展示**当前城市 + 作用域下有在架房源的小区**，随选中的片区联动过滤；私域态（`?p=<providerId>`）严守商户隔离，绝不暴露其他商户的小区 |
| 8 | 公共层复用 | 地图链接构造与坐标校验下沉 `src/core/map.ts`，底部选择器组件下沉 `src/components/MapNavSheet.tsx`，同步升级 `haircut` 场景的 `ShopCard` 共用（符合 `eslint.config.mjs` 跨层边界） |

---

## 2. 现有数据盘点与改造点

| 位置 | 现状 | 本次改造 |
|---|---|---|
| `prisma/schema.prisma` (`Community`) | 已有 `lat`、`lng`、`buildYear`、`elevatorNote`、`tags`、`beachDistanceM`，**缺少 `address`** | 新增 `address String @default("")`（Prisma 迁移） |
| `src/scenes/rental/domain/geo-sync.ts` + `data/geo/yintan.json` | 无 `address` 校验；`山水嘉苑`、`深蓝小城` 坐标为复制的占位值 | Schema 新增可选 `address`；补齐并核实 6 个银滩小区的真实 GCJ-02 坐标与参考地址 |
| `src/scenes/rental/cards.ts` (`PropertyDetailView` / `RentalOrderView`) | `PropertyDetailView` 已有 `communityTags`、`elevatorNote` 但缺 `buildYear`、`communityAddress`、`communityLat/Lng`、`sameCommunityOtherCount`；`RentalOrderView` 缺坐标与地址 | 补齐上述轻量只读字段；`RentalAction` 新增 `{ type: "community_guide", communityId: string }` |
| `src/scenes/rental/ui/PropertyCards.tsx` (`PropertyDetailCard`) | 仅封面左下角展示「片区 · 小区 · 距海约 Xm」，`communityTags` 和 `elevatorNote` 完全未渲染 | 新增紧凑「小区档案区」：地址 + 导航按钮、建成年份/距海/电梯说明、配套标签（最多 5 个）、底部双轻量入口（「小区配套/攻略」+「本小区其他 N 套」） |
| `src/scenes/rental/ui/OrderCards.tsx` (`RentalOrderStatusCard`) | 底部仅有「联系顾问」与「取消意向单」 | 满足时机条件（实地看房/短租 + 进行中）时，新增「一键导航」按钮打开 `MapNavSheet` |
| `src/app/api/rental/listings/route.ts` + `domain/discovery.ts` + `ui/Listings.tsx` | 仅支持 `districtId` 片区筛选，无 `communityId` | API 与 `queryRentalListings` 支持可选 `communityId`；返回当前作用域有房小区列表 `communities[]`；前端支持 URL `communityId` 初始化与二级筛选条 |
| `src/scenes/haircut/ui/ShopCard.tsx` | 直接 `<a href="https://uri.amap.com/...">` 跳高德 | 改用公共 `MapNavSheet`，统一支持高德 / 腾讯 / 百度 + 复制地址 |

---

## 3. 公共地图导航设计（`core` + `components`）

### 3.1 `src/core/map.ts`（纯函数，零外部依赖）

- **坐标合法性校验** `isValidGeoPoint(lat, lng)`：排除 `null / undefined / NaN`、`(0, 0)` 以及越界经纬度（中国境内大致范围校验或标准 `[-90,90] / [-180,180]` 且非双零）。
- **三大地图 URI 构造**（全部使用 GCJ-02 坐标，避免百度偏移）：
  - **高德地图**：`https://uri.amap.com/marker?position=${lng},${lat}&name=${encodeURIComponent(name)}&src=yintan&coordinate=gaode&callnative=1`
  - **腾讯地图**：`https://apis.map.qq.com/uri/v1/marker?marker=coord:${lat},${lng};title:${encodeURIComponent(name)};addr:${encodeURIComponent(address)}&referer=yintan`
  - **百度地图**：`https://api.map.baidu.com/marker?location=${lat},${lng}&title=${encodeURIComponent(name)}&content=${encodeURIComponent(address)}&output=html&coord_type=gcj02&src=yintan`
- **地址兜底函数** `formatCommunityAddress({ cityName, districtName, communityName, address })`：有 `address` 直接返回；否则返回 `${cityName}${districtName}${communityName}`。

### 3.2 `src/components/MapNavSheet.tsx`（通用移动端底部抽屉）

- 入参：`name`（目的地名）、`address`（展示地址）、`lat?`、`lng?`。
- 展示：标题栏（目的地 + 地址文本）→ 若坐标有效，展示「高德地图 / 腾讯地图 / 百度地图」三个外链选项（`target="_blank" rel="noopener noreferrer"`，移动端可自动拉起 App 或网页版）→ 「复制地址」按钮（`navigator.clipboard.writeText` + 降级提示「已复制」）。
- 无障碍与移动端体验：底部 safe-area 适配、点击遮罩关闭、ESC 关闭。

---

## 4. `rental` 场景功能明细

### 4.1 房源详情卡「小区档案区」

在 `PropertyDetailCard` 描述下方、底部主按钮上方插入一块轻量暖底卡片（`bg-[#FAF8F5]`）：
1. **顶行**：`MapPin` + `{communityName}` + 简短地址，右侧放**「导航」按钮**（点击弹出 `MapNavSheet`）。
2. **元信息行**：`{buildYear ? 建于 ${buildYear} 年 : ""}` · `距海约 ${beachDistanceM}m` · `{elevatorNote}`（按实际非空字段拼接）。
3. **小区配套标签**：渲染 `communityTags.slice(0, 5)`（如「市政集中供暖」「步行5分钟早市」「近医院」）。
4. **快捷联动行**（文字按钮/胶囊，不抢主 CTA「预约看房 / 查空房算价」视觉权重）：
   - **「小区配套与攻略」**：触发 0-Token 动作 `{ type: "community_guide", communityId }`。
   - **「本小区其他房源（N 套）」**：仅当 `sameCommunityOtherCount > 0` 时展示；点击用 `h.navigate('/rental/listings?...')` 带上 `city / p / mode / communityId` 打开房源库 overlay。

### 4.2 0-Token 动作：`community_guide`

- 位置：`src/scenes/rental/fallback.ts`（`runRentalAction`）+ `src/scenes/rental/cards.ts`（`rentalActionSchema`）。
- 执行逻辑：
  1. 按 `communityId` 且强制校验 `cityId === ctx.cityId` 查询 `Community` + `District`（防跨城越权查询）。
  2. 调用 `searchKnowledge(`${community.name} ${district.name} 配套 供暖 交通 优缺点`, { sceneId: "rental", cityId: ctx.cityId, communityId: community.id, topK: 3, skipEmbed: true })`。
  3. 确定性拼接 2–3 句简洁结构化说明（位置/片区、建成年份、距海距离、供暖与电梯特点、核心标签）；若知识库命中则附带 `knowledge_sources` 卡片。
  4. 下发快捷建议：`["看本小区其他房源", "约看刚才那套", "对比其他供暖好房"]`。

### 4.3 房源库按小区筛选（`/rental/listings`）

- `queryRentalListings` 增加可选 `communityId` 过滤条件，并返回 `communities: { id, name, districtId, count }[]`（基于**当前城市 + 私域 `scopeProviderId` + 当前意图下的在架房源**聚合得出，绝不泄露其他商户或 0 套房的小区）。
- 前端 `Listings.tsx` 读取 URL `communityId` 参数作为初始选中态；在片区胶囊下方（或选中片区/URL 带 `communityId` 时）展示简洁的小区横向胶囊条，切换片区时自动清空不匹配的小区选中态。

---

## 5. 开发计划与工期估算（约 2–2.5 人日）

| 阶段 | 内容 | 工期 | 验收标准 |
|---|---|---:|---|
| **Step 1 数据与公共层** | `Community.address` 迁移、`geo-sync.ts` 与 `yintan.json` 坐标地址修正、`src/core/map.ts`、`src/components/MapNavSheet.tsx`、`ShopCard` 接入复用 | 0.5d | `geo:sync` 幂等通过；`map.ts` 单测覆盖三地图 URI、坐标校验与地址兜底；理发店卡片导航正常 |
| **Step 2 后端契约与 0-Token 动作** | 扩展 `PropertyDetailView`（含同小区其他在架数，强绑 `scopeProviderId`）与 `RentalOrderView` 坐标地址；新增 `community_guide` 动作；`/api/rental/listings` 支持 `communityId` 与有房小区返回 | 0.75d | 集成测试验证私域隔离（商户 A 详情卡与房源库不统计/不展示商户 B 同小区房源）；`community_guide` 0-Token 返回正确 |
| **Step 3 前端卡片与房源库 UI** | `PropertyDetailCard` 小区档案区与导航按钮、`RentalOrderStatusCard` 条件导航按钮、`Listings.tsx` URL `communityId` 联动与小区筛选条 | 0.75d | 微信 H5 / 移动端真机验证：高德/腾讯/百度跳转、复制地址、实地 vs 视频看房凭证卡显隐正确、overlay 跳转与回带 AI 对比流畅 |
| **Step 4 回归测试** | 补充单元测试与跨商户隔离测试；`npm test`、`typecheck`、`lint` 全绿 | 0.25d | 无 ESLint 跨层违规，全部回归测试通过 |

---

## 6. 后续可选扩展（本次不做）

1. **小区实拍/航拍公区图集**：待平台积累 `Community.sharedMedia` 素材后，作为画廊独立分区「小区环境」并入详情页。
2. **微信 JS-SDK `wx.openLocation` 增强**：正式服务号配置 JS 安全域名后，在微信内置浏览器内可直接唤起微信原生地图页，非微信环境继续使用 `MapNavSheet`。
3. **导航点击埋点**：待报表 M1 `RentalEvent` 上线后，可顺手增加 `COMMUNITY_NAVIGATE` 事件衡量实地看房意向强度。

---

## 7. 业务价值评估与利弊分析

### 7.1 定位与优先级

**结论：值得做，但定位是「高 ROI 的信任与履约加分项」，不是用来拉新或促升级的独立主卖点。**

- **资产复用率极高**：`buildYear`、`elevatorNote`、`communityTags`、`beachDistanceM`、坐标和知识库均已就绪，用 2–2.5 人日盘活，零额外模型/API 费用、零微信 JS-SDK 配置。
- **切中异地/旅居看房断点**：外地客户最常重复询问“发我个定位”“哪年的、有电梯吗”“早市和医院远不远”，提前解决在卡片里能减少顾问重复答疑和放鸽子。
- **按价值排序**：
  - **必做（高价值）**：① 一键导航（详情卡 + 实地看房/短租进行中凭证卡）；② 详情卡「小区档案区」透出已有字段。
  - **顺手做（中高价值）**：③ `community_guide` 0-Token 攻略卡（知识库从“问了才冒出来”变成“点一下就能看”，演示效果直观且不耗额度）。
  - **看规模（中价值）**：④ 同小区联动（单店房源少时命中率低；等门店达 30–100+ 套、尤其同小区多套托管公寓时才真正发力）。

### 7.2 利弊对比

| 维度 | 利（收益） | 弊 / 风险（注意点） |
|---|---|---|
| **用户体验** | 从“看房 → 查配套 → 导航到现场”闭环顺畅，高德/腾讯/百度三选一 + 复制地址兼容几乎所有移动端场景 | 详情卡宽 `340px`，小区档案区需保持紧凑，避免把主 CTA「预约看房 / 查空房算价」挤出首屏 |
| **转化与履约** | 凭证卡自带导航，降低外地客户找不到门、临时放弃的概率；年份/电梯/配套标签直接增强信任感 | **不会直接驱动购买高档套餐**，属于“做好了显专业，没做也能凑合用”的基础体验 |
| **顾问效率** | 减少“发定位、讲小区”的重复微信沟通，把精力留给谈价格与带看 | 新店录入平台库外的新小区时，需通过 `geo:sync` 补坐标和地址（轻量维护成本） |
| **数据与口碑** | 盘活现有 `Community` 表与知识库；顺带统一升级理发店 `ShopCard` 导航组件 | **最大风险是坐标错误**（当前 `yintan.json` 仍有占位坐标）。导错门会直接伤信任——**宁可隐藏导航只留复制地址，也绝不能放错坐标** |

> **排期建议**：不阻塞首个 pilot 客户上线；上线后顺手核准该客户涉及小区的真实 GCJ-02 坐标，再按 2–2.5 人日排期（可先 1 天上导航 + 档案区，再补同小区联动与 `community_guide`）。

---

## 8. 销售与演示营销文案

> 对外沟通避免技术术语（GCJ-02、0-Token、RAG、主数据等），聚焦**省事、显专业、少跑空、客户觉得靠谱**。

### 8.1 宣传页 / PPT 短文案
> **标题**：懂房子，更懂周边——外地客户自己就能看明白、找得到  
> **副标题**：内置本地小区档案、周边配套攻略与一键地图导航。房源详情自带年份、电梯、距海和生活配套；约完看房/入住凭证直接点开高德、腾讯或百度导航到门口，少问你十遍“怎么走”，专业感拉满。

### 8.2 给中介老板的 30 秒口播话术
> “做外地客户最怕什么？房子刚看上，接着连问五句：这小区哪年的？有没有电梯？周围买菜远不远？你发我个定位。以前全靠你翻微信、找定位、一条条回。  
> 我们把本地小区档案和地图导航直接嵌在房源卡片和预约单里了。客户点一下就能看配套攻略、顺手看同小区还有没有其他房；约好实地看房，凭证卡上直接唤起高德/腾讯/百度导航到小区门口——**你少回重复消息，客户觉得你店特别靠谱。**”

### 8.3 现场演示 3 步剧本
1. **打开一套房的详情卡**，指着小区档案区：*“你看，建成年份、电梯、离海多远、周围早市医院，客户不用问，卡片上写得明明白白。”*
2. **点击「小区配套与攻略」**：*“点这一下直接弹小区介绍和资料来源，而且不花你的 AI 次数，外地老人带家里人看房特别认这个。”*
3. **打开已确认的实地看房凭证卡，点击「一键导航」**：*“客户到银滩了，打开预约单一点就能选高德、腾讯或百度导航过去；要是微信视频带看，就不会冒这个按钮，细节都替你想好了。”*
