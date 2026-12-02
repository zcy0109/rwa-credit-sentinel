import { parse } from "csv-parse/sync";
import ExcelJS from "exceljs";
import yauzl from "yauzl";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  createCanvas,
  DOMMatrix,
  ImageData,
  Path2D,
  loadImage,
} from "@napi-rs/canvas";
import { createWorker } from "tesseract.js";
import type {
  EvidenceRow,
  ExtractedField,
  ImportDraft,
} from "@rwa-sentinel/shared";
import type { Extraction } from "./fileExtractor.js";
Object.assign(globalThis, { DOMMatrix, ImageData, Path2D });
type Cell = { text: string; location: string; formula?: boolean };
type Line = {
  location: string;
  text: string;
  cells?: Cell[];
  method: ExtractedField["method"];
};
const aliases: Record<string, string> = {
  invoicenumber: "invoiceNumber",
  invoiceno: "invoiceNumber",
  invoiceid: "invoiceNumber",
  发票号: "invoiceNumber",
  发票号码: "invoiceNumber",
  seller: "seller",
  supplier: "seller",
  vendor: "seller",
  卖方: "seller",
  供应商: "seller",
  销方: "seller",
  buyer: "buyer",
  customer: "buyer",
  买方: "buyer",
  购方: "buyer",
  客户: "buyer",
  currency: "currency",
  币种: "currency",
  货币: "currency",
  amount: "amountMinor",
  total: "amountMinor",
  totalamount: "amountMinor",
  金额: "amountMinor",
  含税金额: "amountMinor",
  本次金额: "amountMinor",
  amountminor: "amountMinor",
  金额分: "amountMinor",
  ordernumber: "orderNumber",
  orderno: "orderNumber",
  ponumber: "orderNumber",
  订单号: "orderNumber",
  采购订单号: "orderNumber",
  duedate: "dueDate",
  到期日: "dueDate",
  到期日期: "dueDate",
  issuedat: "issuedAt",
  issuedate: "issuedAt",
  date: "issuedAt",
  签发日期: "issuedAt",
  开票日期: "issuedAt",
  日期: "issuedAt",
  accepted: "accepted",
  验收: "accepted",
  已验收: "accepted",
  验收状态: "accepted",
  invoicespaid: "invoicesPaid",
  已付款笔数: "invoicesPaid",
  latepayments: "latePayments",
  逾期笔数: "latePayments",
  recordid: "recordId",
  recordnumber: "recordId",
  deliveryid: "recordId",
  shipmentid: "recordId",
  paymentid: "recordId",
  reference: "recordId",
  流水号: "recordId",
  凭证编号: "recordId",
  交付编号: "recordId",
  收款编号: "recordId",
  relatedrecordid: "relatedRecordId",
  原收款编号: "relatedRecordId",
  关联流水号: "relatedRecordId",
  paidamount: "paidAmountMinor",
  paidamountminor: "paidAmountMinor",
  累计收款: "paidAmountMinor",
  累计收款金额: "paidAmountMinor",
  累计收款分: "paidAmountMinor",
};
const normalized = (s: string) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s_\-().（）]/g, "")
    .trim();
const fieldOf = (s: string) => aliases[normalized(s)];
function valueOf(
  field: string,
  raw: string,
  header: string,
): string | number | boolean | undefined {
  const text = raw.trim();
  if (!text) return undefined;
  if (field === "amountMinor" || field === "paidAmountMinor") {
    const t = text
      .replace(/^(USD|CNY|EUR|RMB)\s*/i, "")
      .replace(/[$¥￥€\s]/g, "");
    if (
      normalized(header).includes("minor") ||
      normalized(header).endsWith("分")
    )
      return /^\d+$/.test(t) && Number.isSafeInteger(Number(t))
        ? Number(t)
        : undefined;
    if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(t)) return undefined;
    const [whole, decimal = ""] = t.replace(/,/g, "").split(".");
    const v = Number(whole) * 100 + Number(decimal.padEnd(2, "0"));
    return Number.isSafeInteger(v) ? v : undefined;
  }
  if (["invoicesPaid", "latePayments"].includes(field))
    return /^\d+$/.test(text) ? Number(text) : undefined;
  if (field === "accepted") {
    if (/^(true|yes|accepted|是|已验收|通过)$/i.test(text)) return true;
    if (/^(false|no|rejected|否|未验收|未通过)$/i.test(text)) return false;
    return undefined;
  }
  if (field === "issuedAt" || field === "dueDate") {
    const t = text.replace(/\//g, "-");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(t)) return undefined;
    const n = Date.parse(t);
    return Number.isFinite(n) && new Date(n).toISOString().slice(0, 10) === t
      ? t
      : undefined;
  }
  return field === "currency" ? text.toUpperCase() : text;
}
async function zipCheck(bytes: Buffer) {
  await new Promise<void>((resolve, reject) =>
    yauzl.fromBuffer(bytes, { lazyEntries: true }, (err, zip) => {
      if (err || !zip) {
        reject(new Error("Excel 文件损坏。"));
        return;
      }
      let size = 0,
        count = 0;
      zip.on("error", reject);
      zip.on("entry", (entry) => {
        size += entry.uncompressedSize;
        count++;
        if (
          size > 20_000_000 ||
          count > 2000 ||
          entry.generalPurposeBitFlag & 1
        ) {
          zip.close();
          reject(new Error("Excel 解压后超过 20 MB、条目过多或包含加密内容。"));
          return;
        }
        zip.readEntry();
      });
      zip.on("end", () => {
        zip.close();
        resolve();
      });
      zip.readEntry();
    }),
  );
}
async function ocr(bytes: Buffer): Promise<string> {
  const directory =
    process.env.SENTINEL_OCR_PATH ??
    fileURLToPath(new URL("../../../../data/ocr/", import.meta.url));
  if (
    !existsSync(directory + "/eng.traineddata") ||
    !existsSync(directory + "/chi_sim.traineddata")
  )
    throw new Error(
      "本地 OCR 语言包未安装，请在项目目录运行 npm run setup:ocr。",
    );
  const worker = await createWorker(["eng", "chi_sim"], 1, {
    langPath: directory,
    cachePath: directory,
    gzip: false,
  });
  try {
    const result = await worker.recognize(bytes);
    return result.data.text;
  } finally {
    await worker.terminate();
  }
}
async function readLines(
  draft: ImportDraft,
  bytes: Buffer,
  warnings: string[],
): Promise<Line[]> {
  const lines: Line[] = [];
  if (draft.mime === "text/csv") {
    const rows = parse(bytes.toString("utf8"), {
      bom: true,
      skip_empty_lines: true,
      relax_column_count: true,
      max_record_size: 10000,
    }) as string[][];
    if (rows.length > 501) throw new Error("CSV 最多支持 500 条记录。");
    rows.forEach((r, i) => {
      if (r.length > 40) throw new Error("CSV 列数超过 40。");
      lines.push({
        location: `CSV 第 ${i + 1} 行`,
        text: r.join(" | "),
        cells: r.map((text, j) => ({
          text,
          location: `CSV 行 ${i + 1}，列 ${j + 1}`,
        })),
        method: "table",
      });
    });
  } else if (
    draft.mime ===
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  ) {
    await zipCheck(bytes);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(bytes as any);
    if (workbook.worksheets.length > 5)
      throw new Error("Excel 最多支持 5 张工作表。");
    for (const sheet of workbook.worksheets) {
      if (sheet.rowCount > 501 || sheet.columnCount > 40)
        throw new Error("每张工作表最多支持 500 条记录、40 列。");
      sheet.eachRow((row, n) => {
        const cells: Cell[] = [];
        for (let c = 1; c <= sheet.columnCount; c++) {
          const cell = row.getCell(c);
          const value = cell.value;
          const formula = !!(
            value &&
            typeof value === "object" &&
            ("formula" in value || "sharedFormula" in value)
          );
          if (formula)
            warnings.push(
              `${sheet.name}!${cell.address} 含公式，未使用公式缓存作为核验数据，请人工填写并确认。`,
            );
          cells.push({
            text: formula
              ? ""
              : value instanceof Date
                ? value.toISOString().slice(0, 10)
                : cell.text,
            location: `${sheet.name}!${cell.address}`,
            formula,
          });
        }
        lines.push({
          location: `${sheet.name} 第 ${n} 行`,
          text: cells.map((c) => c.text).join(" | "),
          cells,
          method: "table",
        });
      });
    }
  } else if (draft.mime === "application/pdf") {
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const task = pdfjs.getDocument({
      data: new Uint8Array(bytes),
      useSystemFonts: true,
    });
    const pdf = await task.promise;
    try {
      if (pdf.numPages > 5)
        throw new Error("PDF 最多支持 5 页，请分拆后上传。");
      for (let n = 1; n <= pdf.numPages; n++) {
        const page = await pdf.getPage(n);
        const content = await page.getTextContent();
        const items = content.items.filter(
          (v: any) => typeof v.str === "string",
        ) as any[];
        const length = items.reduce((s, x) => s + x.str.trim().length, 0);
        if (length < 20) {
          const viewport = page.getViewport({ scale: 1.6 });
          if (viewport.width * viewport.height > 12_000_000)
            throw new Error("扫描页尺寸过大。");
          const canvas = createCanvas(
            Math.ceil(viewport.width),
            Math.ceil(viewport.height),
          );
          await page.render({
            canvas: canvas as any,
            canvasContext: canvas.getContext("2d") as any,
            viewport,
          }).promise;
          const text = await ocr(canvas.toBuffer("image/png"));
          text
            .split(/\r?\n/)
            .filter(Boolean)
            .forEach((text, i) =>
              lines.push({
                location: `第 ${n} 页 · OCR 行 ${i + 1}`,
                text,
                method: "ocr",
              }),
            );
          warnings.push(`第 ${n} 页使用本地 OCR；所有字段需人工核对。`);
        } else {
          const grouped: { y: number; items: any[] }[] = [];
          for (const item of items) {
            const y = item.transform[5];
            let line = grouped.find((g) => Math.abs(g.y - y) < 3);
            if (!line) {
              line = { y, items: [] };
              grouped.push(line);
            }
            line.items.push(item);
          }
          grouped
            .sort((a, b) => b.y - a.y)
            .forEach((line, i) =>
              lines.push({
                location: `第 ${n} 页 · 第 ${i + 1} 行`,
                text: line.items
                  .sort((a, b) => a.transform[4] - b.transform[4])
                  .map((x) => x.str)
                  .join(" ")
                  .trim(),
                method: "pdf-text",
              }),
            );
        }
        page.cleanup();
      }
    } finally {
      await task.destroy();
    }
  } else {
    const bitmap = await loadImage(bytes);
    if (bitmap.width * bitmap.height > 12_000_000)
      throw new Error("图片超过 1200 万像素，请缩小后上传。");
    const text = await ocr(bytes);
    text
      .split(/\r?\n/)
      .filter(Boolean)
      .forEach((text, i) =>
        lines.push({ location: `图片 · OCR 行 ${i + 1}`, text, method: "ocr" }),
      );
    warnings.push("图片使用本地 OCR；所有字段需人工核对。");
  }
  if (
    lines.length > 2500 ||
    lines.reduce((n, l) => n + l.text.length, 0) > 150000
  )
    throw new Error("提取内容过多，请分拆文件。");
  return lines;
}
export function mapLines(
  draft: ImportDraft,
  lines: Line[],
  warnings: string[],
): Extraction {
  const rows: EvidenceRow[] = [];
  const fields: ExtractedField[] = [];
  let issuedAt = "";
  const set = (
    row: EvidenceRow,
    index: number,
    field: string,
    raw: string,
    header: string,
    location: string,
    method: ExtractedField["method"],
  ) => {
    const value = valueOf(field, raw, header);
    if (value === undefined) {
      if (raw.trim())
        warnings.push(`${location} 的 ${header} 无法可靠转换，请人工填写。`);
      return;
    }
    if (field === "issuedAt") {
      if (issuedAt && issuedAt !== value) {
        warnings.push("同一文件包含不同签发日期，请拆分材料或核对后填写。");
        issuedAt = "";
      } else issuedAt = String(value);
    } else (row as any)[field] = value;
    fields.push({
      row: index + 1,
      field,
      originalValue: String(value),
      quote: raw,
      location,
      method,
    });
  };
  let header: { field: string | undefined; label: string }[] | undefined;
  for (const line of lines) {
    const cells =
      line.cells ??
      (line.text.includes("|")
        ? line.text
            .split("|")
            .map((text) => ({ text: text.trim(), location: line.location }))
        : undefined);
    if (cells) {
      const proposed = cells.map((c) => ({
        field: fieldOf(c.text),
        label: c.text,
      }));
      if (proposed.filter((x) => x.field).length >= 2) {
        header = proposed;
        continue;
      }
      if (header) {
        const row: EvidenceRow = { invoiceNumber: "" };
        const index = rows.length;
        cells.forEach((c, i) => {
          const h = header![i];
          if (h?.field)
            set(row, index, h.field, c.text, h.label, c.location, line.method);
        });
        if (Object.keys(row).length > 1 || row.invoiceNumber) rows.push(row);
        continue;
      }
    }
    const match = line.text.match(/^\s*([^:：]{1,40})\s*[:：]\s*(.+)$/);
    if (match) {
      const field = fieldOf(match[1]!);
      if (field) {
        if (!rows.length) rows.push({ invoiceNumber: "" });
        let row = rows.at(-1)!;
        if (field === "invoiceNumber" && row.invoiceNumber) {
          row = { invoiceNumber: "" };
          rows.push(row);
        }
        set(
          row,
          rows.length - 1,
          field,
          match[2]!,
          match[1]!,
          line.location,
          line.method,
        );
      }
    }
  }
  if (rows.length > 100) throw new Error("提取超过 100 行，请分拆文件。");
  if (!rows.length) rows.push({ invoiceNumber: "" });
  if (!fields.length)
    warnings.push(
      "未识别出可映射字段。请对照原文人工填写；不会自动推断缺失信息。",
    );
  if (!issuedAt) warnings.push("未确认签发日期，请对照原文填写。");
  return {
    sourceText: lines.map(({ location, text }) => ({ location, text })),
    fields,
    warnings: [...new Set(warnings)].slice(0, 80),
    suggested: { ...draft.suggested, issuedAt, rows },
  };
}
let input = "";
for await (const chunk of process.stdin) input += chunk.toString();
try {
  const { draft, base64 } = JSON.parse(input) as {
    draft: ImportDraft;
    base64: string;
  };
  const warnings: string[] = [];
  const lines = await readLines(draft, Buffer.from(base64, "base64"), warnings);
  process.stdout.write(
    "__RESULT__" + JSON.stringify(mapLines(draft, lines, warnings)) + "\n",
  );
} catch (error) {
  process.stdout.write(
    "__RESULT__" +
      JSON.stringify({
        error: error instanceof Error ? error.message : "文件提取失败。",
      }) +
      "\n",
  );
  process.exitCode = 1;
}
