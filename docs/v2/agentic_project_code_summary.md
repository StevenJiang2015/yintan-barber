# 对理解的评估:大体正确,有 4 处需要纠正

## 逐条评估

| 你的理解 | 结论 | 说明 |
|---|---|---|
| `app/` 是路由页面结构 | ✅ 正确 | 包含 `page.tsx`、`layout.tsx`,还有并行路由 `@overlay/(.)gallery`(拦截路由,用于图库弹层)。 |
| `app/api/*` 都是 Route Handler | ✅ 正确 | 共 18 个 `route.ts`。 |
| 这些 handler 是 RSC 组件 | ❌ **有误** | Route Handler **不是** RSC,也不是组件。它是纯服务端的 `(Request) => Response` 函数,不返回 JSX,也不参与 React 渲染树。RSC 指的是 `app/page.tsx`、`layout.tsx` 这类没写 `"use client"` 的页面。 |
| `components/` 基本都是客户端组件 | ✅ 基本正确 | 除 `api.ts`、`pick.ts`、`cards/types.ts` 这些工具或类型文件外,所有 `.tsx` 都带 `"use client"`。它们是**通用、与行业无关**的 UI 骨架:聊天、消息列表、输入框、商家面板、通用卡片分发。 |
| `core/` 是前后端共用的类型和函数 | ⚠️ **不准确** | `core/` 的主体是**服务端内核**,不是前后端共用。<br>• 服务端专用:`db.ts`(Prisma)、`env.ts`、`session.ts`、`jobs.ts`、`workflow.ts`、`agent/runner.ts`(OpenAI)、`adapters/*`。<br>• 只有 `cards.ts`(通用卡片和流事件的**类型**)、`time.ts` 等少数文件能被前端安全引用。<br>• `scenes/cards.ts` 的注释写明了这一条:前端用的是它"客户端安全,不引入服务端模块"。 |
| `core` 包含 agent 调用管理和 adapter 连接管理 | ✅ 正确 | `core/agent/`(runner、tool、chat、parse)是通用 Agent 运行时。`core/adapters/`(sms、wechat、moderation、notifier)是外部服务适配器。 |
| `scenes/` 按业务场景划分,含客户端显示组件和领域逻辑 | ✅ 正确,但要补充 | 目前只有 `haircut` 一个场景。每个场景有 `ui/`(客户端)和 `domain/` + `tools.ts` + `prompt.ts` + `workflow.ts`(服务端)。`scenes/` 根目录还有 3 个**注册表**,你没提到,它们是整个设计的关键。 |

## 纠正后的关键要点

1. **`scenes/` 是"插件",`core/` 是"插件宿主"。**
   - `core/scene.ts` 定义 `Scene` 接口,即插件契约,包含:
     - `tools`
     - `actionSchema`
     - `jobHandlers`
     - `fallbackSuggestions`
   - `core/` 不含任何理发行业的内容(提示词、工具、卡片、状态规则)。
2. **依赖方向是单向的:** `app → scenes → core`,`components ← scenes/ui`。
   - `core/` **不得**引用 `scenes/`。`scenes/index.ts` 的注释明确写着这条规则,我也搜索过,`core/` 里只有注释提到 `scenes`。
3. **`scenes/` 里有 3 个注册表,各管一端:**
   - `scenes/index.ts`:**服务端**注册表。它按 id 取场景(`withScene`),并合并任务处理器。
   - `scenes/cards.ts`:**共享的类型**联合 `Card = CommonCard | HaircutCard`,只含类型,客户端安全。
   - `scenes/ui.ts`:**客户端**渲染器注册表(`"use client"`),按卡片 `type` 分发给 `haircut/ui/*`。
4. **`components/` 与 `scenes/*/ui` 的分工:**
   - `components/` 是通用骨架,不知道有"理发"。
   - `scenes/haircut/ui/` 是理发专属的卡片,通过渲染器注册表**注入**到骨架里,例如 `StyleCards.tsx`、`SlotPickerCard.tsx`。
5. **AI 的安全边界在架构层面:**
   - `core/agent/tool.ts` 只允许两种工具:`read`(只读)和 `propose`(生成确认卡)。
   - 任何写库操作都必须由用户点击卡片后走**确定性接口**完成,不允许大模型直接写。
6. **对话有两条通道:**
   - 自然语言走 LLM 和工具。
   - 按钮、卡片的结构化动作走 `runSceneAction`,**不调用大模型**。

## 图示一:目录与职责分层

```
src/
├─ app/            【路由层】
│   ├─ page.tsx, layout.tsx, gallery/, @overlay/   ← RSC 页面(薄壳,挂载客户端组件)
│   └─ api/**/route.ts                             ← Route Handler(服务端函数,非 RSC)
│        └─ 极薄:parse → getOrCreateUser → withScene(...) → core 管线
│
├─ components/     【客户端·通用 UI 骨架】 "use client"
│   chat/ merchant/ gallery/ cards/(types + 分发)
│
├─ scenes/         【业务场景插件】
│   ├─ index.ts    服务端注册表(withScene / 任务处理器)
│   ├─ cards.ts    共享卡片类型联合(纯类型)
│   ├─ ui.ts       客户端渲染器注册表 "use client"
│   └─ haircut/
│        ├─ index.ts / tools.ts / prompt.ts / workflow.ts / fallback.ts
│        ├─ domain/ (booking、availability、notify、merchant、jobs …)  ← 服务端
│        ├─ cards.ts                                                   ← 类型
│        └─ ui/ (CardView、StyleCards、SlotPickerCard …)               ← 客户端
│
├─ core/           【服务端内核 + 少量共享类型】
│   ├─ scene.ts      Scene 插件契约
│   ├─ agent/        runner / tool / chat / parse(LLM 运行时)
│   ├─ adapters/     sms / wechat / moderation / notifier
│   ├─ workflow.ts   通用状态机    jobs.ts  通用任务队列
│   ├─ db / env / session / http   基础设施
│   └─ cards.ts / time.ts          ← 可共享的类型与函数
│
└─ generated/prisma  ORM 生成代码
```

## 图示二:依赖方向和运行位置

```mermaid
flowchart LR
  subgraph Browser["浏览器(客户端)"]
    C["components/<br/>通用 UI 骨架"]
    SU["scenes/ui.ts<br/>渲染器注册表"]
    HU["scenes/haircut/ui/*<br/>理发卡片"]
    C -->|按 card.type 分发| SU --> HU
  end

  subgraph Server["服务端"]
    P["app/page.tsx<br/>(RSC)"]
    R["app/api/**/route.ts<br/>(Route Handler)"]
    SI["scenes/index.ts<br/>withScene"]
    HD["scenes/haircut/<br/>tools · prompt · domain · workflow"]
    CORE["core/<br/>agent · adapters · workflow · jobs · db"]
    R --> SI --> HD
    R --> CORE
    HD -->|实现 Scene 接口| CORE
  end

  P -. 挂载 .-> C
  C == "fetch / NDJSON 流" ==> R
  CORE --> EXT[("LLM · DB · 微信 · 短信")]

  T["scenes/cards.ts<br/>共享类型"] -.类型.- C
  T -.类型.- HD
  X["core/cards.ts"] -.类型.- T
```

## 图示三:一次对话请求的完整流程

```mermaid
sequenceDiagram
  participant U as ChatApp(client)
  participant R as /api/chat route
  participant S as scenes.withScene
  participant A as core/agent/chat+runner
  participant H as haircut Scene
  U->>R: POST {scene, message | action}
  R->>S: 按 scene id 取插件
  S->>A: handleChatTurn(scene, user, input)
  alt 结构化动作(按钮/卡片)
    A->>H: runSceneAction(确定性,不调 LLM)
  else 自然语言
    A->>H: prompt + tools → LLM
    H-->>A: read 查询 / propose 生成确认卡
  end
  A-->>U: NDJSON 流:text / card / suggest
  U->>U: 按 card.type 查 sceneCardRenderers 渲染
```

## 一句话总结

- `app` 负责路由:页面是 RSC,API 是服务端函数。
- `components` 是通用客户端骨架。
- `core` 是服务端内核(Agent 运行时、适配器、基础设施),外加少量共享类型。
- `scenes` 是行业插件,按"服务端 domain"和"客户端 ui"两侧拆开,并通过三个注册表接入宿主。
- 依赖单向,`core` 不知道 `scenes`。新增场景只需在注册表里各加一行。