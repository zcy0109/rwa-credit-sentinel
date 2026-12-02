import { mkdir, stat, rename } from "node:fs/promises";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
const root = resolve("data/ocr");
await mkdir(root, { recursive: true });
for (const lang of ["eng", "chi_sim"]) {
  const target = resolve(root, lang + ".traineddata");
  try {
    if ((await stat(target)).size > 100000) continue;
  } catch {}
  const url = `https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/main/${lang}.traineddata`;
  await new Promise((resolve, reject) => {
    const child = spawn(
      "curl",
      [
        "-fL",
        "--retry",
        "3",
        "--retry-all-errors",
        "--retry-delay",
        "2",
        "--connect-timeout",
        "15",
        "--max-time",
        "180",
        url,
        "-o",
        target + ".tmp",
      ],
      { stdio: "inherit" },
    );
    child.on("error", reject);
    child.on("exit", (code) =>
      code === 0
        ? resolve()
        : reject(
            new Error(
              "OCR language download failed. Retry npm run setup:ocr with working network/proxy.",
            ),
          ),
    );
  });
  await rename(target + ".tmp", target);
}
console.log(
  "Local English and Simplified Chinese OCR language files are ready. Documents are not uploaded to an external service.",
);
