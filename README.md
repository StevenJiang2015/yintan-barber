# 乳山银滩 AI 服务平台 · 理发预约 MVP

服务号菜单打开的 H5 对话页面，完整流程如下：

**对话看发型 → 预约 → 店家确认 → 双向通知 → 服务完成 → 评价**

- AI 只负责理解用户和发起交互；预约等业务由确定性代码处理。
- 支持富媒体卡片。
- 只有 2 个页面：对话页 `/`，以及图库页 `/gallery`（以全屏层方式打开）。商家确认在对话页的商家模式中完成。

- 架构与设计说明：[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- Agentic 应用技术评估与脚手架最佳实践：[docs/AGENTIC_PLAYBOOK.md](docs/AGENTIC_PLAYBOOK.md)
- 平台底座评估（新增场景 × 商家规模化）：[docs/PLATFORM_ASSESSMENT.md](docs/PLATFORM_ASSESSMENT.md)
- 原始方案：[docs/barber_booking_tech_plan_v2.md](docs/barber_booking_tech_plan_v2.md)

## 技术栈

- **应用框架**：Next.js 16（App Router）、React 19、TypeScript、Tailwind CSS 4
- **数据库**：Prisma 7 + PostgreSQL
  - 本地使用内置 PostgreSQL
  - 演示环境使用 Neon
  - 生产环境使用阿里云 RDS
- **大模型**：阿里云百炼 `qwen-plus`，通过 OpenAI 兼容接口调用；没有 API Key 时可使用内置规则引擎
- **部署**：
  - 演示环境：Vercel Hobby + cron-job.org
  - 生产环境：阿里云 ECS + Docker Compose

## 代码结构

- `src/core/`：与业务无关的核心（Agent 运行时、工具定义、状态机引擎、任务队列、对话、令牌、手机号、微信/短信适配器）。**ESLint 禁止它引用场景或页面代码。**
- `src/scenes/haircut/`：理发预约场景插件（提示词、工具、卡片、状态规则、业务实现、卡片组件）。
- `src/scenes/index.ts`、`cards.ts`、`ui.ts`：场景注册表（服务端、前端类型、前端卡片渲染器）。
- `src/app/`、`src/components/`：页面、接口路由与页面外壳。

新增业务场景的步骤见 [docs/ARCHITECTURE.md 第 3.3 节](docs/ARCHITECTURE.md)。

## 本地快速开始

需要 Node.js 20.19 或更高版本。不需要 Docker 或 Homebrew。

```bash
npm install
cp .env.example .env              # 默认：规则引擎 + 短信 mock + 不接微信 + 演示模式

# 终端 1：启动本地 PostgreSQL 17（数据保存在 .local-pg/）
npm run db:local

# 终端 2：首次运行时初始化数据库，然后启动应用
npx prisma migrate deploy && npm run db:seed
npm run dev                       # 打开 http://localhost:3000（用浏览器手机模式查看）

# 可选，终端 3：每分钟触发一次定时任务（超时、提醒、自动完成）
npm run cron:local
```

> 如果 `npm install` 报错 `EACCES`，原因是 `~/.npm` 缓存目录中有属于 root 的文件。可以执行 `sudo chown -R $(id -u):$(id -g) ~/.npm` 修复，或临时使用 `npm_config_cache=/tmp/npm-cache npm install`。

## 验证清单

| 步骤 | 操作 |
|---|---|
| 1. 用户流程 | 打开 `/`。直接在首页轮播卡点选一款发型（可随时点【暂停】或【全部(21)】），随后在弹出的【选择到店时间】卡片中点选理发师、人数、日期和时段并点【确认时间】，确认卡即出现。手机号可随便填，验证码填 `123456`，然后点【确认预约】 |
| 2. 自然语言 | 直接输入“明天下午3点两个人”“给老伴看看短发”“地址在哪”“我的预约” |
| 3. 图库 | 点发型轮播卡右上角【全部(21) ›】，会以一致的暖白 + 深青卡片风格打开全屏图库。可以切换分类、看大图、勾选两款对比，再点【选这款，带回对话】 |
| 4. 店家确认 | 在 `npm run dev` 的终端日志中，找到 `💈 新预约待确认 … http://localhost:3000/?m=…&t=…`，在新标签页打开该链接，然后点【确认接单】 |
| 5. 回到用户页 | 15 秒内会出现“✅ 店家已确认”，顶部也会出现预约状态条 |
| 6. 完成与评价 | 在商家页点【⏩ 自动完成】，用户页会出现评价卡。打星后，再回复一句感受 |
| 7. 店主绑定 | 运行 `npm run merchant:link`，打开输出的链接。之后用户页顶栏会出现“商家”入口（`/?m=list`） |
| 8. 自动化 | 运行 `npm run smoke`，执行 26 项端到端检查。⚠️ 它会清空本地数据库中的预约、对话和用户数据 |

## 常用脚本

| 命令 | 说明 |
|---|---|
| `npm run dev` / `build` / `start` | 开发、构建、启动 |
| `npm run typecheck` / `lint` | 类型检查、代码检查（含核心/场景分层规则） |
| `npm run db:local` | 启动本地内置 PostgreSQL |
| `npm run db:migrate` | 修改 `schema.prisma` 后生成并应用迁移（开发环境） |
| `npm run db:deploy` | 应用迁移（演示和生产环境） |
| `npm run db:seed` | 写入店铺、项目和发型种子数据（可重复执行） |
| `npm run cron:local` | 本地模拟每分钟定时任务 |
| `npm run merchant:link` | 生成店主绑定链接（7 天有效） |
| `npm run test:scene` | 单元测试：工具定义、场景插件、状态机引擎、场景注册表与任务前缀、令牌、时间解析 |
| `npm run smoke` | 端到端冒烟测试（只能在本地数据库运行） |

## 环境变量

完整说明见 [.env.example](.env.example)。主要的模式开关如下：

| 变量 | 可选值 | 说明 |
|---|---|---|
| `LLM_MODE` | `mock` / `dashscope` | 选 `dashscope` 时需要填写 `DASHSCOPE_API_KEY`。调用失败时会自动降级为规则引擎 |
| `WECHAT_MODE` | `off` / `test` / `prod` | 测试号或正式服务号，需要填写 `WECHAT_APPID`、`WECHAT_SECRET`、`WECHAT_TOKEN`、`WECHAT_TPL_GENERIC` |
| `SMS_MODE` | `mock` / `aliyun` | `mock` 模式下验证码固定为 `123456`，通知只写日志。`aliyun` 模式尚未接入，见架构文档第 7 节 |
| `DEMO_MODE` | `true` / `false` | 开启后，可使用“快进”功能，商家链接只校验签名。正式上线前必须关闭 |
| `IMAGE_BASE_URL` | OSS Bucket 地址 | 留空时：`imageKeys` 里的完整 http(s) 地址直接使用（演示用 Unsplash 图），其余 key 用内置占位图 |

## 部署

### 演示环境：Vercel Hobby（免费）

1. 把代码推送到 GitHub，然后在 Vercel 导入项目。框架选择 Next.js，函数区域在 `vercel.json` 中已固定为 `sin1`。
2. 在 Neon 免费版创建新加坡地域的数据库：
   - Vercel 环境变量 `DATABASE_URL` 填带 `-pooler` 的连接池地址。
   - 本地 `DIRECT_DATABASE_URL` 填直连地址，然后执行 `npm run db:deploy && npm run db:seed`。
3. 在 Vercel 中配置环境变量：`APP_BASE_URL` 填演示域名；`SESSION_SECRET`、`TOKEN_SECRET`、`CRON_SECRET` 用 `openssl rand -hex 32` 生成；再按需填写 LLM 和微信相关变量。
4. 绑定演示域名。阿里云云解析中添加 CNAME，指向 Vercel 提供的地址。`*.vercel.app` 在国内通常无法访问。
5. 在 [cron-job.org](https://cron-job.org) 新建任务：
   - 每分钟执行一次，请求 `GET https://<演示域名>/api/cron/tick`
   - 请求头：`Authorization: Bearer <CRON_SECRET>`
6. 在微信测试号后台配置：
   - 网页授权域名：演示域名
   - 接口配置 URL：`https://<演示域名>/api/wechat`
   - 自定义模板，内容为 `{{title.DATA}} {{detail.DATA}} {{remark.DATA}}`

### 生产环境：阿里云（资质到位后）

```bash
# ECS 上（已安装 Docker），.env 中 DATABASE_URL 填 RDS 内网地址
docker compose build
docker compose run --rm migrate          # prisma migrate deploy
docker compose up -d                     # nginx + web + cron（每分钟 tick）
```

还需要完成以下配置：

- **域名**：把 `deploy/nginx/default.conf` 中的 `example.com` 换成已备案域名。
- **证书**：证书文件放到 `deploy/certs/`。
- **网页授权校验**：公众号 `MP_verify_*.txt` 校验文件放到 `deploy/wechat-verify/`。
- **公众号后台**：IP 白名单填写 ECS 公网 IP。

> ⚠️ 数据库会话时区必须是 UTC。迁移 `db_timezone_utc` 会自动设置，`/api/health` 也会检查。原因见架构文档第 4.8 节。
