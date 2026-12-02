import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { documentLabels } from "@rwa-sentinel/shared";
import type {
  Assessment,
  CaseEvent,
  DocumentKind,
  EvidenceReference,
  Finding,
  MonitoredCase,
  SourceDocument,
  StoredDocument,
} from "@rwa-sentinel/shared";

export const canonical = (value: unknown): string =>
  JSON.stringify(normalize(value));
function normalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, normalize(v)]),
    );
  return value;
}
export const digest = (value: unknown): string =>
  createHash("sha256").update(canonical(value)).digest("hex");
const key = (s: string | undefined) =>
  (s ?? "").normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
const kinds: DocumentKind[] = [
  "invoice",
  "purchase_order",
  "delivery",
  "payment_history",
];
const day = 86_400_000;
const fieldLabels: Record<string, string> = {
  seller: "卖方",
  buyer: "买方",
  currency: "币种",
  amountMinor: "金额",
  orderNumber: "订单号",
  dueDate: "到期日期",
};
export class CaseError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Source locations are JSON row/field references, not claims of verified commercial truth. */
export function assessCase(
  record: MonitoredCase,
  peers: MonitoredCase[],
  now: Date,
): Assessment {
  const findings: Finding[] = [];
  const ref = (
    owner: MonitoredCase,
    doc: StoredDocument,
    row: number,
    field: string,
  ): EvidenceReference => ({
    caseId: owner.id,
    documentId: doc.id,
    documentName: doc.name,
    row: row + 1,
    field,
    value: String(
      field === "issuedAt"
        ? doc.issuedAt
        : (doc.rows[row]?.[field as keyof SourceDocument["rows"][number]] ??
            "缺失"),
    ),
  });
  const add = (
    code: string,
    severity: Finding["severity"],
    title: string,
    detail: string,
    references: EvidenceReference[] = [],
  ) => findings.push({ code, severity, title, detail, references });
  const coverage = kinds.map((kind) => ({
    kind,
    present: record.documents.some((d) => d.kind === kind),
  }));
  for (const item of coverage)
    if (!item.present)
      add(
        "missing_" + item.kind,
        "review",
        "材料不完整",
        `缺少${documentLabels[item.kind]}，不能完成四类材料交叉核验。`,
      );
  for (const doc of record.documents) {
    const age = now.getTime() - Date.parse(doc.issuedAt);
    if (age > 90 * day || age < -day)
      add(
        "document_date",
        "review",
        "材料日期需要复核",
        age < 0 ? "签发日期在未来。" : "材料距签发已超过 90 天。",
        [ref(record, doc, 0, "issuedAt")],
      );
  }
  const invoices = record.documents
    .filter((d) => d.kind === "invoice")
    .flatMap((doc) => doc.rows.map((row, i) => ({ doc, row, i })));
  let invoiceTotalMinor = 0;
  const seen = new Set<string>();
  for (const { doc, row, i } of invoices) {
    const invoiceKey = key(row.seller) + "|" + key(row.invoiceNumber);
    if (seen.has(invoiceKey))
      add(
        "duplicate_local",
        "block",
        "案件内重复发票",
        "同一卖方和发票号重复出现，金额不重复计入。",
        [ref(record, doc, i, "invoiceNumber")],
      );
    else {
      invoiceTotalMinor += row.amountMinor ?? 0;
      seen.add(invoiceKey);
    }
    for (const field of [
      "seller",
      "buyer",
      "currency",
      "amountMinor",
      "orderNumber",
      "dueDate",
    ] as const) {
      if (row[field] === undefined || row[field] === "")
        add(
          "invoice_missing_" + field,
          "review",
          "发票字段缺失",
          `需要补充${fieldLabels[field]}。`,
          [ref(record, doc, i, field)],
        );
    }
    if (row.currency && row.currency !== record.currency)
      add(
        "case_currency",
        "block",
        "融资币种与发票不一致",
        "不同币种不直接合计。",
        [ref(record, doc, i, "currency")],
      );
    if (
      row.dueDate &&
      Date.parse(row.dueDate) < Date.parse(now.toISOString().slice(0, 10))
    )
      add("overdue", "review", "发票已经到期", "需要补充结算情况或人工复核。", [
        ref(record, doc, i, "dueDate"),
      ]);
    for (const kind of kinds.filter((k) => k !== "invoice")) {
      const matches = record.documents
        .filter((d) => d.kind === kind)
        .flatMap((d) => d.rows.map((r, j) => ({ d, r, j })))
        .filter((m) => key(m.r.invoiceNumber) === key(row.invoiceNumber));
      if (!matches.length) {
        add(
          "unmatched_" + kind,
          "review",
          "未找到对应凭证",
          `发票 ${row.invoiceNumber} 缺少匹配的${documentLabels[kind]}。`,
          [ref(record, doc, i, "invoiceNumber")],
        );
        continue;
      }
      if (matches.length > 1)
        add(
          "ambiguous_" + kind,
          "review",
          "存在多个匹配记录",
          `发票 ${row.invoiceNumber} 的${documentLabels[kind]}有多个候选，需要澄清。`,
          matches.map((m) => ref(record, m.d, m.j, "invoiceNumber")),
        );
      for (const { d, r, j } of matches) {
        const fields =
          kind === "payment_history"
            ? (["seller", "buyer", "currency"] as const)
            : ([
                "seller",
                "buyer",
                "currency",
                "amountMinor",
                "orderNumber",
              ] as const);
        for (const field of fields) {
          if (r[field] === undefined || row[field] === undefined)
            add(
              "missing_" + field,
              "review",
              "交叉核验字段不足",
              `${documentLabels[kind]}的${fieldLabels[field]}无法与发票比较。`,
              [ref(record, doc, i, field), ref(record, d, j, field)],
            );
          else if (key(String(row[field])) !== key(String(r[field])))
            add(
              "mismatch_" + field,
              "block",
              field === "amountMinor" ? "凭证金额冲突" : "凭证字段冲突",
              `发票与${documentLabels[kind]}的${fieldLabels[field]}不一致。`,
              [ref(record, doc, i, field), ref(record, d, j, field)],
            );
        }
        if (kind === "delivery" && r.accepted !== true)
          add(
            "delivery_not_accepted",
            "block",
            "交付未确认验收",
            "验收状态缺失或未接受，不能批准。",
            [ref(record, d, j, "accepted")],
          );
        if (kind === "payment_history") {
          if (
            r.invoicesPaid === undefined ||
            r.latePayments === undefined ||
            r.invoicesPaid === 0
          )
            add(
              "payment_unknown",
              "review",
              "付款历史不足",
              "需要有效的付款笔数和逾期笔数。",
              [ref(record, d, j, "invoicesPaid")],
            );
          else if (r.latePayments > r.invoicesPaid)
            add(
              "payment_invalid",
              "block",
              "付款统计矛盾",
              "逾期笔数超过已付款笔数。",
              [
                ref(record, d, j, "latePayments"),
                ref(record, d, j, "invoicesPaid"),
              ],
            );
          else if (r.latePayments / r.invoicesPaid > 0.1)
            add(
              "late_payments",
              "review",
              "历史逾期比例超过规则阈值",
              "超过 10%，此阈值为试用规则，未经信用损失校准。",
              [
                ref(record, d, j, "latePayments"),
                ref(record, d, j, "invoicesPaid"),
              ],
            );
        }
      }
    }
    for (const peer of peers.filter((p) => p.id !== record.id))
      for (const other of peer.documents.filter((d) => d.kind === "invoice"))
        other.rows.forEach((otherRow, j) => {
          if (
            row.seller &&
            key(otherRow.seller) === key(row.seller) &&
            key(otherRow.invoiceNumber) === key(row.invoiceNumber)
          )
            add(
              "duplicate_cross_case",
              "block",
              "跨案件重复发票",
              `本工作区案件「${peer.title}」包含相同卖方和发票号。不能据此判断其他平台融资情况。`,
              [
                ref(record, doc, i, "invoiceNumber"),
                ref(peer, other, j, "invoiceNumber"),
              ],
            );
        });
  }
  const ceiling = Math.floor(invoiceTotalMinor * 0.8);
  if (invoices.length && record.requestedMinor > ceiling)
    add(
      "advance_limit",
      "review",
      "申请金额超过发票总额的 80%",
      "需要降低申请金额或补充材料；本版不允许覆盖此限制。",
    );
  const outcome = findings.some((f) => f.severity === "block")
    ? "blocked"
    : findings.length
      ? "review"
      : "ready";
  return {
    policyVersion: "invoice-evidence/v1",
    outcome,
    findings,
    invoiceTotalMinor,
    suggestedCapMinor:
      outcome === "ready" ? Math.min(record.requestedMinor, ceiling) : 0,
    checkedAt: now.toISOString(),
    evidenceDigest: digest(
      record.documents
        .map((d) => ({ id: d.id, digest: d.digest }))
        .sort((a, b) => a.id.localeCompare(b.id)),
    ),
    coverage,
  };
}

export class CaseMonitor {
  private db: DatabaseSync;
  constructor(
    path: string,
    private clock: () => Date = () => new Date(),
  ) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(
      "PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS cases (id TEXT PRIMARY KEY, body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS events (sequence INTEGER PRIMARY KEY AUTOINCREMENT, case_id TEXT NOT NULL, body TEXT NOT NULL);",
    );
  }
  close() {
    this.db.close();
  }
  private all(): MonitoredCase[] {
    return (
      this.db.prepare("SELECT body FROM cases ORDER BY id").all() as {
        body: string;
      }[]
    ).map((r) => JSON.parse(r.body));
  }
  private transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  private write(
    record: MonitoredCase,
    kind: string,
    actor: string,
    reason: string,
  ) {
    record.version += 1;
    record.updatedAt = this.clock().toISOString();
    const last = this.db
      .prepare(
        "SELECT body FROM events WHERE case_id = ? ORDER BY sequence DESC LIMIT 1",
      )
      .get(record.id) as { body: string } | undefined;
    const previousHash = last
      ? (JSON.parse(last.body) as CaseEvent).hash
      : "0".repeat(64);
    const unsigned = {
      caseId: record.id,
      kind,
      actor,
      reason,
      at: record.updatedAt,
      previousHash,
      snapshot: record,
    };
    const event = { ...unsigned, hash: digest(unsigned) };
    this.db
      .prepare("INSERT INTO events (case_id, body) VALUES (?, ?)")
      .run(record.id, JSON.stringify(event));
    this.db
      .prepare(
        "INSERT INTO cases (id, body) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET body=excluded.body",
      )
      .run(record.id, JSON.stringify(record));
  }
  private invalidate(record: MonitoredCase, reason: string) {
    if (record.approval?.state === "active")
      record.approval = {
        ...record.approval,
        state: "invalidated",
        invalidatedAt: this.clock().toISOString(),
        invalidationReason: reason,
      };
    record.reviewTask = { ...record.reviewTask, state: "open", reason };
  }
  private refresh(peers = this.all()) {
    for (const record of peers) {
      const assessment = assessCase(record, peers, this.clock());
      if (
        digest({ ...assessment, checkedAt: "" }) !==
        digest({ ...record.assessment, checkedAt: "" })
      ) {
        this.invalidate(record, "关联案件或材料时效发生变化，旧审批已失效。");
        record.assessment = assessment;
        this.write(
          record,
          "monitor_reassessment",
          "system",
          record.reviewTask.reason,
        );
      }
    }
  }
  scan() {
    this.transaction(() => this.refresh());
  }
  list(): MonitoredCase[] {
    this.scan();
    return this.all().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  get(id: string): MonitoredCase {
    this.scan();
    const item = this.all().find((c) => c.id === id);
    if (!item) throw new CaseError(404, "案件不存在。");
    return item;
  }
  private expect(id: string, version: number) {
    const record = this.all().find((c) => c.id === id);
    if (!record) throw new CaseError(404, "案件不存在。");
    if (record.version !== version)
      throw new CaseError(409, "案件已更新，请刷新后重新操作。");
    return record;
  }
  create(
    input: {
      title: string;
      requestedMinor: number;
      currency: string;
      synthetic: boolean;
    },
    actor: string,
  ): MonitoredCase {
    return this.transaction(() => {
      if (this.all().length >= 100)
        throw new CaseError(409, "本地试用版最多保存 100 个案件。");
      const now = this.clock().toISOString();
      const record = {
        ...input,
        id: randomUUID(),
        version: 0,
        evidenceRevision: 0,
        createdAt: now,
        updatedAt: now,
        documents: [],
        reviewTask: { state: "open", reason: "等待材料与首次审核。" },
      } as unknown as MonitoredCase;
      record.assessment = assessCase(record, this.all(), this.clock());
      this.write(record, "case_created", actor, "创建案件");
      return record;
    });
  }
  putDocuments(
    id: string,
    version: number,
    input: SourceDocument[],
    actor: string,
  ): MonitoredCase {
    return this.transaction(() => {
      const record = this.expect(id, version);
      const documents = [...record.documents];
      let changed = false;
      for (const source of input) {
        const contentDigest = digest(source);
        const index = documents.findIndex((d) => d.id === source.id);
        if (index >= 0 && documents[index]?.digest === contentDigest) continue;
        const stored = {
          ...source,
          digest: contentDigest,
          receivedAt: this.clock().toISOString(),
        };
        if (index >= 0) documents[index] = stored;
        else documents.push(stored);
        changed = true;
      }
      if (!changed) return record;
      if (documents.length > 20)
        throw new CaseError(400, "每个案件最多 20 份材料。");
      record.documents = documents;
      record.evidenceRevision += 1;
      this.invalidate(record, "新材料已到达，需基于当前证据重新审批。");
      const peers = this.all().map((c) => (c.id === id ? record : c));
      record.assessment = assessCase(record, peers, this.clock());
      this.write(record, "evidence_updated", actor, record.reviewTask.reason);
      this.refresh(peers);
      return record;
    });
  }
  review(
    id: string,
    version: number,
    action: "approve" | "request_changes",
    reason: string,
    actor: string,
  ): MonitoredCase {
    return this.transaction(() => {
      this.refresh();
      const record = this.expect(id, version);
      if (action === "approve") {
        if (record.assessment.outcome !== "ready")
          throw new CaseError(409, "证据冲突或不足尚未解决，不能批准。");
        if (record.approval?.state === "active") return record;
        record.approval = {
          id: randomUUID(),
          state: "active",
          evidenceRevision: record.evidenceRevision,
          evidenceDigest: record.assessment.evidenceDigest,
          approvedAt: this.clock().toISOString(),
          reviewer: actor,
          reason,
          capMinor: record.assessment.suggestedCapMinor,
        };
        record.reviewTask = { state: "resolved", reason, assignee: actor };
      } else {
        this.invalidate(record, reason);
        record.reviewTask.assignee = actor;
      }
      this.write(
        record,
        action === "approve" ? "review_approved" : "changes_requested",
        actor,
        reason,
      );
      return record;
    });
  }
  authorization(id: string) {
    const record = this.get(id);
    const valid =
      record.approval?.state === "active" &&
      record.approval.evidenceRevision === record.evidenceRevision &&
      record.approval.evidenceDigest === record.assessment.evidenceDigest &&
      record.assessment.outcome === "ready";
    return {
      caseId: id,
      valid: Boolean(valid),
      principalCapMinor: valid ? record.approval!.capMinor : 0,
      currency: record.currency,
      approvalId: record.approval?.id ?? null,
      evidenceRevision: record.evidenceRevision,
      authority: "local-review-only",
      settlementEnabled: false,
      chainAnchored: false,
    };
  }
  history(id: string): CaseEvent[] {
    this.get(id);
    return (
      this.db
        .prepare(
          "SELECT sequence, body FROM events WHERE case_id=? ORDER BY sequence",
        )
        .all(id) as { sequence: number; body: string }[]
    ).map((r) => ({ sequence: r.sequence, ...JSON.parse(r.body) }));
  }
  receipt(id: string) {
    const record = this.get(id);
    const history = this.history(id);
    const receipt = {
      schemaVersion: "rwa-case-receipt/v1",
      exportedAt: this.clock().toISOString(),
      scope:
        "Internal document consistency and local reviewer approval only. No source authenticity, credit prediction, external duplicate-finance coverage, settlement or new on-chain attestation.",
      record,
      history,
      authorization: this.authorization(id),
    };
    return { ...receipt, receiptHash: digest(receipt) };
  }
}
