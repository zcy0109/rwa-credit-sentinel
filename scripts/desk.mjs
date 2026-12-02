import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
const analyst =
  process.env.SENTINEL_ANALYST_TOKEN ?? randomBytes(24).toString("hex");
const reviewer =
  process.env.SENTINEL_REVIEW_TOKEN ?? randomBytes(24).toString("hex");
if (analyst === reviewer || Math.min(analyst.length, reviewer.length) < 16)
  throw new Error("Use distinct role tokens of at least 16 characters.");
console.log("\nRWA Sentinel — local evidence workspace");
console.log("Open http://127.0.0.1:5173");
console.log("Analyst access key:  " + analyst);
console.log("Reviewer access key: " + reviewer);
console.log("Keys are valid for this server session. Do not share them.\n");
const child = spawn(
  process.platform === "win32" ? "npm.cmd" : "npm",
  ["run", "dev"],
  {
    stdio: "inherit",
    env: {
      ...process.env,
      CASPER_MODE: "mock",
      SENTINEL_DB_PATH: resolve("data/sentinel.sqlite"),
      SENTINEL_ANALYST_TOKEN: analyst,
      SENTINEL_REVIEW_TOKEN: reviewer,
    },
  },
);
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => child.kill(signal));
child.on("exit", (code) => process.exit(code ?? 0));
