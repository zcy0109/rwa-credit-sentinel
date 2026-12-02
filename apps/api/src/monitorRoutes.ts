import { timingSafeEqual } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { CaseError, CaseMonitor } from "./services/caseMonitor.js";
import type { SourceDocument } from "@rwa-sentinel/shared";

const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(
    (v) =>
      Number.isFinite(Date.parse(v)) &&
      new Date(v).toISOString().slice(0, 10) === v,
    "Invalid calendar date",
  );
const text = z.string().trim().min(1).max(200);
const row = z
  .object({
    invoiceNumber: text,
    seller: text.optional(),
    buyer: text.optional(),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .optional(),
    amountMinor: z.number().int().positive().max(100_000_000_000).optional(),
    orderNumber: text.optional(),
    dueDate: date.optional(),
    accepted: z.boolean().optional(),
    invoicesPaid: z.number().int().min(0).max(1_000_000).optional(),
    latePayments: z.number().int().min(0).max(1_000_000).optional(),
  })
  .strict();
export const documentSchema = z
  .object({
    id: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),
    name: text,
    kind: z.enum(["invoice", "purchase_order", "delivery", "payment_history"]),
    issuedAt: date,
    rows: z.array(row).min(1).max(100),
  })
  .strict();
const documentsSchema = z
  .array(documentSchema)
  .min(1)
  .max(20)
  .refine(
    (docs) => new Set(docs.map((d) => d.id)).size === docs.length,
    "Duplicate document IDs",
  );
const version = z.number().int().positive();
export type MonitorAccess = {
  analystToken?: string;
  reviewerToken?: string;
  reviewerName?: string;
};
function equal(input: string, expected: string | undefined) {
  if (!expected || expected.length < 16) return false;
  const a = Buffer.from(input),
    b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
export function exampleDocuments(
  now = new Date(),
  invoiceNumber = "INV-DEMO-001",
): SourceDocument[] {
  const issuedAt = now.toISOString().slice(0, 10);
  const dueDate = new Date(now.getTime() + 30 * 86400000)
    .toISOString()
    .slice(0, 10);
  const base = {
    invoiceNumber,
    seller: "Harbor Components",
    buyer: "Northline Manufacturing",
    currency: "USD",
    amountMinor: 12_500_000,
    orderNumber: "PO-2026-104",
  };
  return [
    {
      id: "invoice",
      name: "发票登记.json",
      kind: "invoice",
      issuedAt,
      rows: [{ ...base, dueDate }],
    },
    {
      id: "order",
      name: "采购订单.json",
      kind: "purchase_order",
      issuedAt,
      rows: [{ ...base }],
    },
    {
      id: "delivery",
      name: "交付验收.json",
      kind: "delivery",
      issuedAt,
      rows: [{ ...base, accepted: true }],
    },
    {
      id: "payments",
      name: "历史付款.json",
      kind: "payment_history",
      issuedAt,
      rows: [
        {
          invoiceNumber,
          seller: base.seller,
          buyer: base.buyer,
          currency: "USD",
          invoicesPaid: 31,
          latePayments: 2,
        },
      ],
    },
  ];
}
export function monitorRoutes(monitor: CaseMonitor, access: MonitorAccess) {
  const router = Router();
  router.use((req, res, next) => {
    const token = req.header("authorization")?.replace(/^Bearer /, "") ?? "";
    const analyst = equal(token, access.analystToken);
    const reviewer = equal(token, access.reviewerToken);
    if (!analyst && !reviewer) {
      res
        .status(401)
        .json({
          error: "请输入有效的工作区访问密钥。密钥由本地启动命令生成。",
        });
      return;
    }
    res.locals.role = reviewer ? "reviewer" : "analyst";
    next();
  });
  router.get("/session", (_req, res) =>
    res.json({
      role: res.locals.role,
      reviewer: access.reviewerName ?? "local-reviewer",
    }),
  );
  router.use((req, res, next) => {
    if (req.method !== "GET") {
      const reviewing = /^\/cases\/[^/]+\/review$/.test(req.path);
      if (
        (reviewing && res.locals.role !== "reviewer") ||
        (!reviewing && res.locals.role !== "analyst")
      ) {
        res
          .status(403)
          .json({
            error: reviewing
              ? "此操作需要审核员密钥。"
              : "此操作需要材料录入员密钥。",
          });
        return;
      }
    }
    next();
  });
  router.get("/example", (_req, res) =>
    res.json({ documents: exampleDocuments() }),
  );
  router.get("/cases", (_req, res) => res.json({ cases: monitor.list() }));
  router.post("/cases", (req, res) => {
    const input = z
      .object({
        title: text,
        requestedMinor: z.number().int().positive().max(100_000_000_000),
        currency: z.string().regex(/^[A-Z]{3}$/),
        synthetic: z.boolean().default(false),
      })
      .strict()
      .parse(req.body);
    res.status(201).json(monitor.create(input, "analyst"));
  });
  router.post("/examples", (req, res) => {
    const input = z
      .object({ scenario: z.enum(["consistent", "conflict", "duplicate"]) })
      .strict()
      .parse(req.body);
    // Each independent sample has its own invoice. Duplicate scenario deliberately shares it.
    const invoice = "DEMO-" + crypto.randomUUID().slice(0, 8);
    let record = monitor.create(
      {
        title:
          input.scenario === "conflict"
            ? "金额冲突 · 合成案例"
            : input.scenario === "duplicate"
              ? "重复申请 A · 合成案例"
              : "海港零件 · 合成案例",
        requestedMinor: 10_000_000,
        currency: "USD",
        synthetic: true,
      },
      "analyst",
    );
    const documents = exampleDocuments(new Date(), invoice);
    if (input.scenario === "conflict")
      documents[2]!.rows[0]!.amountMinor = 10_000_000;
    record = monitor.putDocuments(
      record.id,
      record.version,
      documents,
      "analyst",
    );
    if (input.scenario === "duplicate") {
      const second = monitor.create(
        {
          title: "重复申请 B · 合成案例",
          requestedMinor: 10_000_000,
          currency: "USD",
          synthetic: true,
        },
        "analyst",
      );
      monitor.putDocuments(second.id, second.version, documents, "analyst");
      record = monitor.get(record.id);
    }
    res.status(201).json(record);
  });
  router.get("/cases/:id", (req, res) => res.json(monitor.get(req.params.id)));
  router.get("/cases/:id/history", (req, res) =>
    res.json({ events: monitor.history(req.params.id) }),
  );
  router.get("/cases/:id/authorization", (req, res) =>
    res.json(monitor.authorization(req.params.id)),
  );
  router.get("/cases/:id/receipt", (req, res) => {
    res
      .attachment(`case-${req.params.id}.json`)
      .json(monitor.receipt(req.params.id));
  });
  router.put("/cases/:id/evidence", (req, res) => {
    const input = z
      .object({ version, documents: documentsSchema })
      .strict()
      .parse(req.body);
    res.json(
      monitor.putDocuments(
        req.params.id,
        input.version,
        input.documents,
        "analyst",
      ),
    );
  });
  router.post("/cases/:id/review", (req, res) => {
    const input = z
      .object({
        version,
        action: z.enum(["approve", "request_changes"]),
        reason: z.string().trim().min(5).max(1000),
      })
      .strict()
      .parse(req.body);
    res.json(
      monitor.review(
        req.params.id,
        input.version,
        input.action,
        input.reason,
        access.reviewerName ?? "local-reviewer",
      ),
    );
  });
  router.use(
    (
      error: unknown,
      _req: import("express").Request,
      res: import("express").Response,
      _next: import("express").NextFunction,
    ) => {
      if (error instanceof CaseError)
        res.status(error.status).json({ error: error.message });
      else if (error instanceof z.ZodError)
        res
          .status(400)
          .json({
            error: "材料格式不符合要求。请使用 JSON 模板并检查字段。",
            issues: error.issues,
          });
      else {
        console.error(error);
        res.status(500).json({ error: "案件操作失败。" });
      }
    },
  );
  return router;
}
