事项	负责方	需个体户/企业资质？	预计周期	关键依赖 / 备注
阿里云 ECS 部署（+ OSS/CDN/DB）	自己	否	当天	买**大陆包年包月（≥ 3 个月）**以生成备案服务号
企业微信群机器人通知	自己	否（免 ¥300 认证）	5 分钟	配置 wecomWebhook / OPS_WECOM_WEBHOOK，审核期间直接承接订单通知与运维告警
域名购买 + 实名	合作伙伴	强烈建议用其主体	1–2 天	与 ICP 备案、服务号主体保持一致
ICP 备案	合作伙伴	必须（商业业务）	7–20 工作日	最长卡点；依赖 ECS 备案服务号 + 已实名域名
微信服务号 + 认证 + 模板消息	合作伙伴	必须（¥300/年）	1–5 工作日	可先注册认证；「网页授权/JS 安全域名」需等 ICP 备案通过后再配
阿里云短信签名 & 模板	合作伙伴	必须	3–10 工作日	可与备案并行准备，部分审核需已备案域名

上线部署前必做清单
阿里云基础设施配置（约 1 小时）：按 ENGINEERING_VIDEO_CDN_GUARDRAILS.md 配置 OSS（视频私有桶 + 封面公读/Policy + CORS 白名单 + RAM 最小权限子账号）、CDN（A 型鉴权 + Referer + 单 IP 限频 + 日 200GB 硬封顶 + 120GB 预警）、百炼控制台日/月消费告警。
生产环境变量：配置 OSS_*、MEDIA_BASE_URL、MEDIA_CDN_AUTH_KEY、WECHAT_AES_KEY、OPS_WECOM_WEBHOOK，并设 DEMO_MODE=false、LLM_MODE=dashscope。
部署方式建议：优先走 docker-compose.yml（ECS + nginx + 每分钟 cron 容器），规避 Serverless 对 90 秒 ASR 轮询与低频 cron 的限制；若 ECS 前有 SLB，务必配 nginx realip。
真机全链路冒烟：用微信真机实际上传 1 条 30 秒带口播视频 → 等草稿就绪 → 10 秒确认上架 → C 端搜口播里的一个细节词 → 点播视频验签 → 预约微信视频带看。