import { assessCase } from "./invoiceAssessment.js";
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
  ImportDraft,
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

export class CaseMonitor {
  private db: DatabaseSync;
  constructor(
    path: string,
    private clock: () => Date = () => new Date(),
  ) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(
      "PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS cases (id TEXT PRIMARY KEY, body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS events (sequence INTEGER PRIMARY KEY AUTOINCREMENT, case_id TEXT NOT NULL, body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS imports (id TEXT PRIMARY KEY, case_id TEXT NOT NULL, body TEXT NOT NULL, bytes BLOB NOT NULL);",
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
    return this.transaction(() =>
      this.applyDocuments(id, version, input, actor),
    );
  }
  private applyDocuments(
    id: string,
    version: number,
    input: SourceDocument[],
    actor: string,
  ): MonitoredCase {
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

  adjustRequest(
    id: string,
    version: number,
    requestedMinor: number,
    reason: string,
  ) {
    return this.transaction(() => {
      const record = this.expect(id, version);
      record.requestedMinor = requestedMinor;
      this.invalidate(record, "融资申请金额已调整，需重新审批。");
      record.assessment = assessCase(
        record,
        this.all().map((c) => (c.id === id ? record : c)),
        this.clock(),
      );
      this.write(record, "request_adjusted", "analyst", reason);
      return record;
    });
  }
  imports(id: string): ImportDraft[] {
    this.get(id);
    return (
      this.db
        .prepare("SELECT body FROM imports WHERE case_id=? ORDER BY rowid DESC")
        .all(id) as { body: string }[]
    ).map((r) => {
      const draft = JSON.parse(r.body) as ImportDraft;
      if (
        draft.status === "extracting" &&
        this.clock().getTime() - Date.parse(draft.createdAt) > 300000
      ) {
        draft.status = "failed";
        draft.error = "提取中断或服务重启，请重新上传，或由审核员排除该文件。";
        this.db
          .prepare("UPDATE imports SET body=? WHERE id=?")
          .run(JSON.stringify(draft), draft.id);
      }
      return draft;
    });
  }
  importFile(
    id: string,
    importId: string,
  ): { draft: ImportDraft; bytes: Uint8Array } {
    const row = this.db
      .prepare("SELECT body,bytes FROM imports WHERE id=? AND case_id=?")
      .get(importId, id) as { body: string; bytes: Uint8Array } | undefined;
    if (!row) throw new CaseError(404, "原文件不存在。");
    return { draft: JSON.parse(row.body), bytes: row.bytes };
  }
  receiveImport(
    id: string,
    version: number,
    name: string,
    mime: string,
    kind: SourceDocument["kind"],
    bytes: Uint8Array,
  ): ImportDraft {
    return this.transaction(() => {
      const record = this.expect(id, version);
      const count = this.db
        .prepare("SELECT COUNT(*) AS n FROM imports WHERE case_id=?")
        .get(id) as { n: number };
      if (count.n >= 40)
        throw new CaseError(409, "每个案件最多保存 40 份原文件。");
      const importId = randomUUID();
      const draft: ImportDraft = {
        id: importId,
        caseId: id,
        name,
        mime,
        sourceHash: createHash("sha256").update(bytes).digest("hex"),
        createdAt: this.clock().toISOString(),
        status: "extracting",
        warnings: [],
        sourceText: [],
        fields: [],
        suggested: {
          id: "source-" + importId,
          name,
          kind,
          issuedAt: "",
          rows: [{ invoiceNumber: "" }],
        },
      };
      this.db
        .prepare("INSERT INTO imports(id,case_id,body,bytes) VALUES (?,?,?,?)")
        .run(importId, id, JSON.stringify(draft), bytes);
      record.pendingImports = [...(record.pendingImports ?? []), importId];
      record.evidenceRevision += 1;
      this.invalidate(record, "收到新原始文件，提取结果尚待核对。");
      record.assessment = assessCase(record, this.all(), this.clock());
      this.write(
        record,
        "source_received",
        "analyst",
        name + " 已接收；待核对期间不能使用旧审批。",
      );
      return draft;
    });
  }
  finishImport(
    id: string,
    importId: string,
    extraction:
      | Pick<ImportDraft, "sourceText" | "fields" | "warnings" | "suggested">
      | { error: string },
  ) {
    return this.transaction(() => {
      const { draft } = this.importFile(id, importId);
      if (draft.status !== "extracting") return draft;
      if ("error" in extraction) {
        draft.status = "failed";
        draft.error = extraction.error;
      } else {
        Object.assign(draft, extraction);
        draft.status = "draft";
      }
      this.db
        .prepare("UPDATE imports SET body=? WHERE id=?")
        .run(JSON.stringify(draft), importId);
      return draft;
    });
  }
  resolveImport(
    id: string,
    importId: string,
    version: number,
    document: SourceDocument | undefined,
    reason: string,
    actor: string,
  ) {
    return this.transaction(() => {
      const record = this.expect(id, version);
      const { draft } = this.importFile(id, importId);
      if (!record.pendingImports?.includes(importId))
        throw new CaseError(409, "此导入已处理，请刷新。");
      if (draft.status === "extracting")
        throw new CaseError(409, "文件正在提取，请稍候。");
      if (document && draft.status !== "draft")
        throw new CaseError(
          409,
          "提取失败的文件不能直接确认，可重新上传或由审核员排除。",
        );
      record.pendingImports = record.pendingImports.filter(
        (v) => v !== importId,
      );
      // Persist the pending-list change within the same outer transaction before applying evidence.
      this.db
        .prepare("UPDATE cases SET body=? WHERE id=?")
        .run(JSON.stringify(record), id);
      if (document) {
        const fields = [
          ...draft.fields.map((f) => ({
            ...f,
            confirmedValue:
              f.field === "issuedAt"
                ? document.issuedAt
                : String(
                    document.rows[f.row - 1]?.[
                      f.field as keyof SourceDocument["rows"][number]
                    ] ?? "",
                  ),
            corrected:
              (f.field === "issuedAt"
                ? document.issuedAt
                : String(
                    document.rows[f.row - 1]?.[
                      f.field as keyof SourceDocument["rows"][number]
                    ] ?? "",
                  )) !== f.originalValue,
          })),
        ];
        document.rows.forEach((r, i) =>
          Object.entries(r).forEach(([field, value]) => {
            if (!fields.some((f) => f.row === i + 1 && f.field === field))
              fields.push({
                row: i + 1,
                field,
                originalValue: "",
                quote: "",
                location: "人工补录",
                method: "manual",
                corrected: true,
                confirmedValue: String(value),
              });
          }),
        );
        const stored = {
          ...document,
          provenance: {
            importId,
            sourceHash: draft.sourceHash,
            confirmedAt: this.clock().toISOString(),
            confirmedBy: actor,
            fields,
          },
        };
        const updated = this.applyDocuments(id, version, [stored], actor);
        draft.status = "confirmed";
        draft.confirmedDocumentId = document.id;
        draft.resolvedReason = reason;
        this.db
          .prepare("UPDATE imports SET body=? WHERE id=?")
          .run(JSON.stringify(draft), importId);
        return updated;
      }
      draft.status = "dismissed";
      draft.resolvedReason = reason;
      this.db
        .prepare("UPDATE imports SET body=? WHERE id=?")
        .run(JSON.stringify(draft), importId);
      this.invalidate(record, "审核员排除了待处理文件，仍需重新审批当前证据。");
      record.assessment = assessCase(record, this.all(), this.clock());
      this.write(record, "source_dismissed", actor, reason);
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
      imports: this.imports(id),
    };
    return { ...receipt, receiptHash: digest(receipt) };
  }
}
