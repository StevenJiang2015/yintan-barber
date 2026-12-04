-- @prisma/adapter-pg 假定数据库会话时区为 UTC（写入不带时区偏移的 UTC 时间、读取时把偏移改写为 +00:00）。
-- 若数据库默认时区不是 UTC（如本地集群跟随系统为 Asia/Shanghai、部分 RDS 默认为 PRC），所有时间会偏移 8 小时。
-- 这里把数据库级默认时区设为 UTC（对新会话生效，经过 PgBouncer 等连接池同样有效）。业务展示时区在应用层固定为 Asia/Shanghai。
DO $$
BEGIN
  EXECUTE format('ALTER DATABASE %I SET timezone TO %L', current_database(), 'UTC');
END
$$;
