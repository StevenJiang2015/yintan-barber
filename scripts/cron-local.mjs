// 本地开发：每 60 秒请求一次 /api/cron/tick，模拟线上的定时触发（cron-job.org / Linux cron）。
import "dotenv/config";

const base = (process.env.APP_BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");
const secret = process.env.CRON_SECRET;

async function tick() {
  try {
    const res = await fetch(`${base}/api/cron/tick`, { headers: { authorization: `Bearer ${secret}` } });
    console.log(new Date().toLocaleTimeString(), res.status, await res.text());
  } catch (e) {
    console.error(new Date().toLocaleTimeString(), "tick 失败:", e.message);
  }
}
tick();
setInterval(tick, 60_000);
