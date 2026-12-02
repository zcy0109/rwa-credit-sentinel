import request from "supertest";
import { createApp } from "../src/app.js";
import { describe, it, expect } from "vitest";
import ExcelJS from "exceljs";
import { createCanvas } from "@napi-rs/canvas";
import { CaseMonitor } from "../src/services/caseMonitor.js";
import { exampleDocuments } from "../src/monitorRoutes.js";
import { extractFile } from "../src/services/fileExtractor.js";
const now = new Date("2026-12-02T10:00:00Z");
const base = () => {
  const m = new CaseMonitor(":memory:", () => now);
  let c = m.create(
    {
      title: "Test",
      requestedMinor: 10000000,
      currency: "USD",
      synthetic: true,
    },
    "analyst",
  );
  c = m.putDocuments(c.id, c.version, exampleDocuments(now), "analyst");
  return { m, c };
};
const pdf = (lines: string[]) => {
  const stream =
    "BT /F1 12 Tf 50 750 Td " +
    lines
      .map(
        (s, i) =>
          (i ? "0 -22 Td " : "") + "(" + s.replace(/[()\\]/g, "\\$&") + ") Tj",
      )
      .join("\n") +
    " ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  ];
  let out = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((s, i) => {
    offsets.push(Buffer.byteLength(out));
    out += `${i + 1} 0 obj\n${s}\nendobj\n`;
  });
  const start = Buffer.byteLength(out);
  out +=
    "xref\n0 6\n0000000000 65535 f \n" +
    offsets
      .slice(1)
      .map((n) => String(n).padStart(10, "0") + " 00000 n \n")
      .join("") +
    `trailer << /Root 1 0 R /Size 6 >>\nstartxref\n${start}\n%%EOF`;
  return Buffer.from(out);
};
describe("v2 balances", () => {
  it("sums two uniquely identified deliveries without false amount conflicts", () => {
    const { m, c } = base();
    try {
      const docs = exampleDocuments(now);
      const row = docs[2]!.rows[0]!;
      docs[2]!.rows = [
        { ...row, recordId: "D1", amountMinor: 5000000 },
        { ...row, recordId: "D2", amountMinor: 7500000 },
      ];
      const result = m.putDocuments(c.id, c.version, docs, "analyst");
      expect(result.assessment.outcome).toBe("ready");
      expect(result.assessment.balances![0]!.deliveredMinor).toBe(12500000);
    } finally {
      m.close();
    }
  });
  it("deduplicates a reused shipment ID and blocks approval", () => {
    const { m, c } = base();
    try {
      const docs = exampleDocuments(now);
      const row = docs[2]!.rows[0]!;
      docs[2]!.rows = [
        { ...row, recordId: "D1", amountMinor: 5000000 },
        { ...row, recordId: "D1", amountMinor: 5000000 },
      ];
      const result = m.putDocuments(c.id, c.version, docs, "analyst");
      expect(result.assessment.findings.map((f) => f.code)).toContain(
        "duplicate_record",
      );
      expect(result.assessment.balances![0]!.deliveredMinor).toBe(5000000);
    } finally {
      m.close();
    }
  });
  it("deducts payments and credits, reconciles refunds, and permits a reduced request only after fresh review", () => {
    const { m, c } = base();
    try {
      const docs = exampleDocuments(now);
      const row = docs[0]!.rows[0]!;
      docs[3]!.rows[0]!.paidAmountMinor = 2500000;
      docs.push(
        {
          id: "cash",
          name: "cash",
          kind: "payment",
          issuedAt: "2026-12-02",
          rows: [{ ...row, recordId: "P1", amountMinor: 2500000 }],
        },
        {
          id: "credit",
          name: "credit",
          kind: "credit_note",
          issuedAt: "2026-12-02",
          rows: [{ ...row, recordId: "C1", amountMinor: 1000000 }],
        },
        {
          id: "refund",
          name: "refund",
          kind: "refund",
          issuedAt: "2026-12-02",
          rows: [
            {
              ...row,
              recordId: "R1",
              relatedRecordId: "P1",
              amountMinor: 500000,
            },
          ],
        },
      );
      let result = m.putDocuments(c.id, c.version, docs, "analyst");
      expect(result.assessment.balances![0]).toMatchObject({
        outstandingMinor: 9500000,
        eligibleMinor: 9500000,
      });
      expect(result.assessment.outcome).toBe("review");
      result = m.adjustRequest(
        c.id,
        result.version,
        7600000,
        "Reduce to current cap",
      );
      expect(result.assessment.outcome).toBe("ready");
      expect(m.authorization(c.id).valid).toBe(false);
    } finally {
      m.close();
    }
  });
  it("does not assume missing payment information means unpaid", () => {
    const { m, c } = base();
    try {
      const docs = exampleDocuments(now);
      delete docs[3]!.rows[0]!.paidAmountMinor;
      const result = m.putDocuments(c.id, c.version, docs, "analyst");
      expect(result.assessment.findings.map((f) => f.code)).toContain(
        "current_payments_unknown",
      );
    } finally {
      m.close();
    }
  });
});
describe("real file imports", () => {
  it("reads CSV cells, suspends approval immediately and attaches server-side provenance only after confirmation", async () => {
    const { m, c } = base();
    try {
      const approved = m.review(
        c.id,
        c.version,
        "approve",
        "Reviewed all evidence",
        "reviewer",
      );
      const bytes = Buffer.from(
        "invoice_number,seller,buyer,currency,amount,issued_at,due_date\nINV-DEMO-001,Harbor Components,Northline Manufacturing,USD,125000.00,2026-12-02,2027-01-01\n",
      );
      const draft = m.receiveImport(
        c.id,
        approved.version,
        "invoice.csv",
        "text/csv",
        "invoice",
        bytes,
      );
      expect(m.authorization(c.id).valid).toBe(false);
      const result = await extractFile(draft, bytes);
      expect(result.suggested.rows[0]!.amountMinor).toBe(12500000);
      expect(
        result.fields.find((f) => f.field === "amountMinor")!.location,
      ).toContain("列 5");
      m.finishImport(c.id, draft.id, result);
      const updated = m.resolveImport(
        c.id,
        draft.id,
        m.get(c.id).version,
        { ...result.suggested, id: "invoice" },
        "Checked source cells",
        "analyst",
      );
      expect(
        updated.documents.find((d) => d.id === "invoice")!.provenance!
          .sourceHash,
      ).toBe(draft.sourceHash);
      expect(updated.pendingImports).toEqual([]);
      expect(m.authorization(c.id).valid).toBe(false);
      expect(Buffer.from(m.importFile(c.id, draft.id).bytes)).toEqual(bytes);
    } finally {
      m.close();
    }
  }, 20000);
  it("reads XLSX cells and refuses to treat a formula cache as extracted numeric evidence", async () => {
    const { m, c } = base();
    try {
      const wb = new ExcelJS.Workbook();
      const sh = wb.addWorksheet("Invoices");
      sh.addRow(["invoice_number", "amount", "issued_at"]);
      sh.addRow(["INV-DEMO-001", 125000, "2026-12-02"]);
      sh.addRow(["INV-OTHER", { formula: "1+1", result: 2 }, "2026-12-02"]);
      const bytes = Buffer.from(await wb.xlsx.writeBuffer());
      const d = m.receiveImport(
        c.id,
        c.version,
        "invoice.xlsx",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "invoice",
        bytes,
      );
      const result = await extractFile(d, bytes);
      expect(
        result.fields.find((f) => f.field === "amountMinor")!.location,
      ).toBe("Invoices!B2");
      expect(result.suggested.rows[1]!.amountMinor).toBeUndefined();
      expect(result.warnings.join(" ")).toContain("公式");
    } finally {
      m.close();
    }
  }, 20000);
  it("extracts text PDF fields with page references", async () => {
    const { m, c } = base();
    try {
      const bytes = pdf([
        "Invoice number: INV-DEMO-001",
        "Seller: Harbor Components",
        "Amount: 125000.00",
        "Issued at: 2026-12-02",
      ]);
      const d = m.receiveImport(
        c.id,
        c.version,
        "invoice.pdf",
        "application/pdf",
        "invoice",
        bytes,
      );
      const result = await extractFile(d, bytes);
      expect(result.suggested.rows[0]!.amountMinor).toBe(12500000);
      expect(result.fields[0]!.location).toContain("第 1 页");
    } finally {
      m.close();
    }
  }, 20000);
  it("performs local OCR on an actual image and retains unconfirmed source locations", async () => {
    const { m, c } = base();
    try {
      const canvas = createCanvas(1400, 600);
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, 1400, 600);
      ctx.fillStyle = "black";
      ctx.font = "36px sans-serif";
      [
        "Invoice number: INV-7788",
        "Seller: Harbor Components",
        "Amount: 125000.00",
        "Issued at: 2026-12-02",
      ].forEach((s, i) => ctx.fillText(s, 40, 80 + i * 90));
      const bytes = canvas.toBuffer("image/png");
      const d = m.receiveImport(
        c.id,
        c.version,
        "scan.png",
        "image/png",
        "invoice",
        bytes,
      );
      const result = await extractFile(d, bytes);
      expect(result.sourceText.map((l) => l.text).join(" ")).toContain(
        "125000",
      );
      expect(result.fields.some((f) => f.method === "ocr")).toBe(true);
      expect(m.get(c.id).pendingImports).toContain(d.id);
    } finally {
      m.close();
    }
  }, 120000);
});

describe("import permission and failure gates", () => {
  it("rejects analyst dismissal and forged provenance; reviewer can dismiss a failed file without reviving approval", async () => {
    const { m, c } = base();
    try {
      const a = "test-analyst-access-token",
        r = "test-reviewer-access-token";
      const app = createApp({
        monitor: m,
        monitorAccess: { analystToken: a, reviewerToken: r },
      });
      const approved = m.review(
        c.id,
        c.version,
        "approve",
        "Reviewed all source evidence",
        "reviewer",
      );
      const d = m.receiveImport(
        c.id,
        approved.version,
        "bad.pdf",
        "application/pdf",
        "invoice",
        Buffer.from("%PDF-corrupt"),
      );
      m.finishImport(c.id, d.id, { error: "Invalid PDF" });
      expect(m.authorization(c.id).valid).toBe(false);
      const version = m.get(c.id).version;
      expect(
        (
          await request(app).get(
            `/api/monitor/cases/${c.id}/imports/${d.id}/source`,
          )
        ).status,
      ).toBe(401);
      expect(
        (
          await request(app)
            .post(`/api/monitor/cases/${c.id}/imports/${d.id}/dismiss`)
            .auth(a, { type: "bearer" })
            .send({ version, reason: "Exclude broken file" })
        ).status,
      ).toBe(403);
      expect(
        (
          await request(app)
            .post(`/api/monitor/cases/${c.id}/imports/${d.id}/confirm`)
            .auth(a, { type: "bearer" })
            .send({
              version,
              document: {
                ...exampleDocuments(now)[0],
                provenance: { sourceHash: "invented" },
              },
              confirmed: true,
              reason: "Forged source data",
            })
        ).status,
      ).toBe(400);
      const dismissed = await request(app)
        .post(`/api/monitor/cases/${c.id}/imports/${d.id}/dismiss`)
        .auth(r, { type: "bearer" })
        .send({
          version,
          reason: "Corrupt duplicate excluded after source review",
        });
      expect(dismissed.status).toBe(200);
      expect(m.authorization(c.id).valid).toBe(false);
    } finally {
      m.close();
    }
  });
  it("recovers abandoned extraction to an actionable failure after five minutes", () => {
    let time = now;
    const m = new CaseMonitor(":memory:", () => time);
    try {
      const c = m.create(
        {
          title: "Recovery",
          requestedMinor: 100,
          currency: "USD",
          synthetic: true,
        },
        "analyst",
      );
      const d = m.receiveImport(
        c.id,
        c.version,
        "x.csv",
        "text/csv",
        "invoice",
        Buffer.from("x"),
      );
      time = new Date(now.getTime() + 301000);
      expect(m.imports(c.id)[0]!.status).toBe("failed");
      expect(m.get(c.id).pendingImports).toContain(d.id);
    } finally {
      m.close();
    }
  });
});
