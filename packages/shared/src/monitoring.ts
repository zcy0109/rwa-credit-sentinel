export type DocumentKind =
  | "invoice"
  | "purchase_order"
  | "delivery"
  | "payment_history";
export type EvidenceRow = {
  invoiceNumber: string;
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
  policyVersion: "invoice-evidence/v1";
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
  payment_history: "付款记录",
};
