import { z } from "zod";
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
export const rowSchema = z
  .object({
    invoiceNumber: text,
    recordId: text.optional(),
    relatedRecordId: text.optional(),
    paidAmountMinor: z.number().int().min(0).max(100_000_000_000).optional(),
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
    kind: z.enum([
      "invoice",
      "purchase_order",
      "delivery",
      "payment_history",
      "payment",
      "refund",
      "credit_note",
    ]),
    issuedAt: date,
    rows: z.array(rowSchema).min(1).max(100),
  })
  .strict();
export const documentsSchema = z
  .array(documentSchema)
  .min(1)
  .max(20)
  .refine(
    (docs) => new Set(docs.map((d) => d.id)).size === docs.length,
    "Duplicate document IDs",
  );
