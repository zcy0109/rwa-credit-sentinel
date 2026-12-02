import "dotenv/config";
import { createApp } from "./app.js";

const app = createApp();
const port = Number(process.env.PORT ?? 8787);

const server = app.listen(port, "127.0.0.1", () => {
  console.log(`RWA Credit Sentinel API listening on http://localhost:${port}`);
});

// Detect evidence expiry while the local service is running; writes also trigger scans.
const scanTimer = setInterval(() => {
  try { app.locals.monitor.scan(); } catch (error) { console.error("Monitor scan failed", error); }
}, 60_000);
scanTimer.unref();
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => {
  clearInterval(scanTimer);
  server.close(() => { app.locals.monitor.close(); process.exit(0); });
});
