import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { ImportDraft } from "@rwa-sentinel/shared";
export type Extraction = Pick<
  ImportDraft,
  "sourceText" | "fields" | "warnings" | "suggested"
>;
let active = false;
export function extractionAvailable() {
  return !active;
}
/** Parse untrusted files in a short-lived process, with bounded time/output and no document-supplied URLs. */
export async function extractFile(
  draft: ImportDraft,
  bytes: Uint8Array,
): Promise<Extraction> {
  if (active) throw new Error("另一个文件正在提取，请稍后重试。");
  active = true;
  try {
    return await new Promise((resolve, reject) => {
      const ts = import.meta.url.endsWith(".ts");
      const worker = fileURLToPath(
        new URL(
          ts ? "./fileExtractorWorker.ts" : "./fileExtractorWorker.js",
          import.meta.url,
        ),
      );
      const child = spawn(
        process.execPath,
        [
          ...(ts ? ["--import", "tsx"] : []),
          "--max-old-space-size=384",
          worker,
        ],
        { stdio: ["pipe", "pipe", "pipe"] },
      );
      let output = "",
        error = "";
      let settled = false;
      const finish = (failure?: Error, value?: Extraction) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        child.kill();
        failure ? reject(failure) : resolve(value!);
      };
      const timer = setTimeout(
        () =>
          finish(new Error("提取超过 120 秒。请缩小文件或分拆页面后重试。")),
        120_000,
      );
      child.stdout.on("data", (chunk) => {
        output += chunk.toString();
        if (output.length > 4_000_000)
          finish(new Error("提取结果过大，请分拆文件。"));
      });
      child.stderr.on("data", (chunk) => {
        error = (error + chunk.toString()).slice(-4000);
      });
      child.on("error", (e) => finish(e));
      child.stdin.on("error", () => {});
      child.on("exit", () => {
        try {
          const line = output
            .split("\n")
            .find((l) => l.startsWith("__RESULT__"));
          if (!line)
            throw new Error(
              "无法解析文件，请检查文件是否损坏或受密码保护。" +
                (error.includes("ENOMEM") ? " 内存不足。" : ""),
            );
          const result = JSON.parse(line.slice(10));
          if (result.error) throw new Error(result.error);
          finish(undefined, result);
        } catch (e) {
          finish(e instanceof Error ? e : new Error("文件提取失败。"));
        }
      });
      child.stdin.end(
        JSON.stringify({
          draft,
          base64: Buffer.from(bytes).toString("base64"),
        }),
      );
    });
  } finally {
    active = false;
  }
}
