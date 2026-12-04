// 本地开发用 PostgreSQL（无需 Docker / Homebrew）。数据保存在 .local-pg/，Ctrl+C 停止。
import EmbeddedPostgres from "embedded-postgres";
import { existsSync } from "node:fs";

const port = Number(process.env.LOCAL_PG_PORT ?? 54329);
const dataDir = new URL("../.local-pg", import.meta.url).pathname;
const fresh = !existsSync(dataDir);

const pg = new EmbeddedPostgres({
  databaseDir: dataDir,
  user: "postgres",
  password: "postgres",
  port,
  persistent: true,
});

if (fresh) await pg.initialise();
await pg.start();
if (fresh) await pg.createDatabase("yintan");

console.log(`\n✅ 本地 PostgreSQL 已启动: postgresql://postgres:postgres@localhost:${port}/yintan`);
console.log("   保持此窗口运行，Ctrl+C 停止。\n");

const stop = async () => {
  await pg.stop();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
