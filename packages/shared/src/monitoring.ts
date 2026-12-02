export type DocumentKind =
  | "invoice"
  | "purchase_order"
  | "delivery"
  | "payment_history"
  | "payment"
  | "refund"
  | "credit_note";
export type EvidenceRow = {
  invoiceNumber: string;
  recordId?: string;
  relatedRecordId?: string;
  paidAmountMinor?: number;
  seller?: string;
  buyer?: string;
  currency?: string;
  amountMinor?: number;
  orderNumber?: string;
  dueDate?: string;
  accepted?: boolean;
  invoicesPaid?: number;
  latePayments?: number;
};
export type SourceDocument = {
  id: string;
  name: string;
  kind: DocumentKind;
  issuedAt: string;
  rows: EvidenceRow[];
};
export type StoredDocument = SourceDocument & {
  digest: string;
  receivedAt: string;
  provenance?: {
    importId: string;
    sourceHash: string;
    confirmedAt: string;
    confirmedBy: string;
    fields: ExtractedField[];
  };
};
export type EvidenceReference = {
  caseId: string;
  documentId: string;
  documentName: string;
  row: number;
  field: string;
  value: string;
};
export type Finding = {
  code: string;
  severity: "block" | "review";
  title: string;
  detail: string;
  references: EvidenceReference[];
};
export type Assessment = {
  policyVersion: "invoice-evidence/v1" | "invoice-evidence/v2";
  balances?: InvoiceBalance[];
  eligibleReceivableMinor?: number;
  outcome: "ready" | "review" | "blocked";
  findings: Finding[];
  invoiceTotalMinor: number;
  suggestedCapMinor: number;
  checkedAt: string;
  evidenceDigest: string;
  coverage: { kind: DocumentKind; present: boolean }[];
};
export type CaseApproval = {
  id: string;
  state: "active" | "invalidated";
  evidenceRevision: number;
  evidenceDigest: string;
  approvedAt: string;
  reviewer: string;
  reason: string;
  capMinor: number;
  invalidatedAt?: string;
  invalidationReason?: string;
};
export type MonitoredCase = {
  id: string;
  title: string;
  requestedMinor: number;
  currency: string;
  synthetic: boolean;
  version: number;
  evidenceRevision: number;
  createdAt: string;
  updatedAt: string;
  documents: StoredDocument[];
  pendingImports?: string[];
  assessment: Assessment;
  approval?: CaseApproval;
  reviewTask: { state: "open" | "resolved"; reason: string; assignee?: string };
};
export type CaseEvent = {
  sequence: number;
  caseId: string;
  kind: string;
  actor: string;
  reason: string;
  at: string;
  previousHash: string;
  hash: string;
  snapshot: MonitoredCase;
};
export const documentLabels: Record<DocumentKind, string> = {
  invoice: "发票",
  purchase_order: "采购订单",
  delivery: "交付凭证",
  payment_history: "付款历史与余额声明",
  payment: "收款流水",
  refund: "退款流水",
  credit_note: "贷项通知",
};

export type InvoiceBalance = {
  invoiceNumber: string;
  invoicedMinor: number;
  orderedMinor: number;
  deliveredMinor: number;
  creditedMinor: number;
  paidMinor: number;
  refundedMinor: number;
  outstandingMinor: number;
  eligibleMinor: number;
  paymentKnown: boolean;
};
export type ExtractedField = {
  row: number;
  field: string;
  originalValue: string;
  quote: string;
  location: string;
  method: "table" | "pdf-text" | "ocr" | "manual";
  corrected?: boolean;
  confirmedValue?: string;
};
export type ImportDraft = {
  id: string;
  caseId: string;
  name: string;
  mime: string;
  sourceHash: string;
  createdAt: string;
  status: "extracting" | "draft" | "failed" | "confirmed" | "dismissed";
  error?: string;
  warnings: string[];
  sourceText: { location: string; text: string }[];
  fields: ExtractedField[];
  suggested: SourceDocument;
  confirmedDocumentId?: string;
  resolvedReason?: string;
};
