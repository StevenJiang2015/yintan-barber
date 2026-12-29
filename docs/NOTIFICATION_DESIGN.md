# 异步消息通知设计与业务场景说明

> 适用范围：买卖看房预约（`PropertyOrder.kind === "VIEWING"`）  
> 核心代码：[notify.ts](../src/scenes/rental/domain/notify.ts) · [notifier.ts](../src/core/adapters/notifier.ts) · [wechat.ts](../src/core/adapters/wechat.ts) · [handlers.ts](../src/scenes/rental/domain/handlers.ts) · [workflow.ts](../src/scenes/rental/workflow.ts)

---

## 1. 设计原则

为了保持系统简单、可控、零误扣费，当前异步通知方案明确遵循 5 条原则：

1. **只聚焦买卖看房场景**：外部推送仅针对 `kind === "VIEWING"`；按天短租（`STAY`）暂不发外部通知，仅保留对话页站内卡片。
2. **B 端顾问唯一通道 = 企业微信群机器人**：依赖 `provider.wecomWebhook`，不查、不推 `ProviderMember.openid`；文案带 `staff.name`，方便顾问群里一眼认领。
3. **C 端用户唯一通道 = 微信模板消息**：依赖 `user.openid`（同时配合对话页站内提示/订单卡）。
4. **短信只用于 C 端验证码**：`core/adapters/notifier.ts` 默认禁用通知短信（`allowSms: false`），杜绝任何业务通知误发短信产生费用。
5. **不做多通道兜底**：缺少 `openid` 或 `wecomWebhook` 时，直接落 `NotifyLog`（`channel = "log"`），不跨通道重试。

---

## 2. 通道与事件矩阵

| 事件 | 触发时机 | C 端用户（站内卡片） | C 端用户（微信模板） | B 端顾问（企微群机器人） | 备注 |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `order_submitted` | 客户提交看房预约 | 订单状态卡 | — | ✅ | 含房源、时间、顾问名、脱敏手机、备注、工作台直达链接 |
| `order_remark_updated` | 客户修改/补充备注（`PENDING` / `CONFIRMED`） | 更新后订单状态卡 | — | ✅ | C 端当前对话已实时出更新卡，无需再发微信模板 |
| `order_cancel`（`user`） | 客户主动取消预约 | 状态提示 | — | ✅ | 提醒顾问原时段已释放 |
| `order_confirm` | 顾问确认预约 | 状态提示 | ✅ | — | 同步排入 `rental.auto_complete` 与 `rental.remind_viewing` |
| `order_reject` | 顾问婉拒预约 | 状态提示 | ✅ | — | 附婉拒原因（如有） |
| `order_cancel`（`merchant`） | 顾问取消预约 | 状态提示 | ✅ | — | 提醒客户重新预约或联系顾问 |
| `order_expire` | 待确认超时自动释放 | 状态提示 | ✅ | ✅ | 看房 2 小时未确认自动释放，双端同步感知避免漏单 |
| `viewing_remind` | 看房前 2 小时（`CONFIRMED`） | 提醒提示卡 | ✅ | ✅ | 仅在 `startAt - 2h > now` 时入队；取消/拒绝/完成时自动撤销 |
| `complete` | 顾问标记完成 / 到期自动完成 | 状态提示 | — | — | 不发外部微信模板，保持克制 |

> **说明**：所有外部发送都走异步 `Job` 队列（`rental.notify` / `rental.remind_viewing` / `rental.expire_order`），不阻塞用户或顾问接口响应。

---

## 3. 典型业务链路

### 3.1 新预约提交 → 确认 → 前 2 小时提醒
1. **C 端提交**：事务内落库 `PropertyOrder (PENDING)` + 站内 `rental_order_status` 卡 + 入队 `rental.notify (order_submitted)` + 入队 `rental.expire_order (+2h)`。
2. **B 端接单**：顾问从企微群通知点链接直达工作台，点击「确认」→ 状态变 `CONFIRMED` → 撤销 `expire_order` → 入队 `rental.notify (order_confirm)` 给 C 端发微信模板 → 若 `startAt - 2h > now`，入队 `rental.remind_viewing`。
3. **到期提醒**：生产环境 `cron` 每分钟触发 `/api/cron/tick` 执行到期的 `rental.remind_viewing`，校验订单仍为 `VIEWING + CONFIRMED` 后：
   - 写 C 端站内提醒卡；
   - 给 C 端发微信模板（`channel: "wechat"`）；
   - 给 B 端发企微群消息（`channel: "wecom"`）。

### 3.2 客户补充/修改备注
- 客户在对话中说“帮我加个备注：想带老人一起看采光”，AI 调用 `updateMyPropertyOrderRemark`（仅限本人名下 `PENDING` / `CONFIRMED` 订单）。
- 原地更新 `PropertyOrder.remark`，对话内立即返回更新后的 `rental_order_status` 站内卡，同时入队 `rental.notify (order_remark_updated)` 推到 B 端企微群。

### 3.3 取消与超时释放
- 任何取消/婉拒/完成动作都会调用 `cancelJobs` 清理尚未执行的 `expire_order`、`auto_complete`、`remind_viewing`。
- 若待确认看房单 2 小时无人处理，`expire_order` 将状态转为 `EXPIRED`，同时推 **C 端微信模板 + B 端企微群**。

---

## 4. 微信模板与上线切换说明

- **当前开发/测试阶段**：[wechat.ts](../src/core/adapters/wechat.ts) 通过 `resolveTemplate(event, msg)` 默认路由到测试号通用模板 `WECHAT_TPL_GENERIC`（字段 `title` / `detail` / `remark`）。
- **正式服务号上线时**：拿到正式审核通过的类目模板 ID 与字段名后，只需在 `resolveTemplate(event, msg)` 里按 `event` 增加映射并配置对应环境变量，**无需改动业务层代码**。
- **企微群机器人**：商户记录配置 `wecomWebhook` 即可立即生效。
- **短信验证码**：仍仅在 `src/core/phone.ts` 的 `sendVerifyCode` 中调用；正式上线需在 `src/core/adapters/sms.ts` 实现 `aliyunSend` 并切换 `SMS_MODE=aliyun`。
- **生产依赖**：阿里云部署后务必配置定时任务每分钟请求 `/api/cron/tick`（携带 `CRON_SECRET`），否则 `expire_order`、`auto_complete`、`remind_viewing` 不会自动触发。
