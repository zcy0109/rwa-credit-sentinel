import { useEffect, useState } from "react";
import { Upload, FileText, X, CheckCircle2, Download } from "lucide-react";
import {
  documentLabels,
  type DocumentKind,
  type EvidenceRow,
  type ImportDraft,
  type MonitoredCase,
  type SourceDocument,
} from "@rwa-sentinel/shared";
const fields: { key: keyof EvidenceRow; label: string; type?: string }[] = [
  { key: "invoiceNumber", label: "发票号" },
  { key: "seller", label: "卖方" },
  { key: "buyer", label: "买方" },
  { key: "currency", label: "币种（USD/CNY/EUR）" },
  { key: "amountMinor", label: "本条分配给该发票的金额（分）", type: "number" },
  { key: "recordId", label: "分笔凭证唯一编号" },
  { key: "relatedRecordId", label: "关联原收款编号（退款必填）" },
  { key: "orderNumber", label: "采购订单号" },
  { key: "dueDate", label: "到期日期", type: "date" },
  { key: "accepted", label: "是否验收", type: "boolean" },
  {
    key: "paidAmountMinor",
    label: "当前发票累计已收款（分，退款前）",
    type: "number",
  },
  { key: "invoicesPaid", label: "历史已付款笔数", type: "number" },
  { key: "latePayments", label: "历史逾期笔数", type: "number" },
];
const relevant: Record<DocumentKind, (keyof EvidenceRow)[]> = {
  invoice: [
    "invoiceNumber",
    "seller",
    "buyer",
    "currency",
    "amountMinor",
    "orderNumber",
    "dueDate",
  ],
  purchase_order: [
    "invoiceNumber",
    "seller",
    "buyer",
    "currency",
    "amountMinor",
    "orderNumber",
    "recordId",
  ],
  delivery: [
    "invoiceNumber",
    "seller",
    "buyer",
    "currency",
    "amountMinor",
    "orderNumber",
    "recordId",
    "accepted",
  ],
  payment_history: [
    "invoiceNumber",
    "seller",
    "buyer",
    "currency",
    "paidAmountMinor",
    "invoicesPaid",
    "latePayments",
  ],
  payment: [
    "invoiceNumber",
    "seller",
    "buyer",
    "currency",
    "amountMinor",
    "recordId",
  ],
  refund: [
    "invoiceNumber",
    "seller",
    "buyer",
    "currency",
    "amountMinor",
    "recordId",
    "relatedRecordId",
  ],
  credit_note: [
    "invoiceNumber",
    "seller",
    "buyer",
    "currency",
    "amountMinor",
    "recordId",
  ],
};
export default function ImportPanel({
  record,
  token,
  role,
  onChanged,
}: {
  record: MonitoredCase;
  token: string;
  role: "analyst" | "reviewer";
  onChanged: () => Promise<void>;
}) {
  const [imports, setImports] = useState<ImportDraft[]>([]),
    [kind, setKind] = useState<DocumentKind>("invoice");
  const [draft, setDraft] = useState<ImportDraft>(),
    [document, setDocument] = useState<SourceDocument>(),
    [rowIndex, setRowIndex] = useState(0);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [confirmed, setConfirmed] = useState(false),
    [reason, setReason] = useState(""),
    [sourceUrl, setSourceUrl] = useState("");
  const path = "/api/monitor/cases/" + record.id;
  async function api(suffix: string, method = "GET", body?: unknown) {
    const r = await fetch(path + suffix, {
      method,
      headers: {
        Authorization: "Bearer " + token,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = await r.json();
    if (!r.ok) throw new Error(json.error ?? "请求失败");
    return json;
  }
  async function refresh() {
    const data = await api("/imports");
    setImports(data.imports);
  }
  async function act(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失败");
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    refresh().catch((e) => setError(e.message));
  }, [record.version, token]);
  useEffect(() => {
    if (!imports.some((d) => d.status === "extracting")) return;
    const timer = setInterval(
      () => refresh().catch((e) => setError(e.message)),
      5000,
    );
    return () => clearInterval(timer);
  }, [imports, token]);
  useEffect(() => {
    if (!draft) return;
    let live = true,
      url = "";
    fetch(path + "/imports/" + draft.id + "/source", {
      headers: { Authorization: "Bearer " + token },
    })
      .then(async (r) => {
        if (!r.ok) throw new Error("无法读取原文件。");
        const blob = await r.blob();
        url = URL.createObjectURL(blob);
        if (live) setSourceUrl(url);
        else URL.revokeObjectURL(url);
      })
      .catch((e) => setError(e.message));
    return () => {
      live = false;
      setSourceUrl("");
      if (url) URL.revokeObjectURL(url);
    };
  }, [draft?.id, token]);
  function open(d: ImportDraft) {
    setDraft(d);
    setDocument(structuredClone(d.suggested));
    setConfirmed(false);
    setReason("");
    setRowIndex(0);
    setError("");
  }
  async function upload(file?: File) {
    if (!file) return;
    await act(async () => {
      if (file.size > 4_000_000) throw new Error("单个文件不能超过 4 MB。");
      const buffer = await file.arrayBuffer();
      let binary = "";
      new Uint8Array(buffer).forEach((n) => (binary += String.fromCharCode(n)));
      const data = await api("/imports", "POST", {
        version: record.version,
        name: file.name,
        kind,
        base64: btoa(binary),
      });
      await onChanged();
      await refresh();
      open(data.draft);
    });
  }
  function setField(key: keyof EvidenceRow, value: string, type?: string) {
    if (!document) return;
    const rows = [...document.rows];
    const row = { ...rows[rowIndex]! };
    if (!value) delete row[key];
    else
      (row as any)[key] =
        type === "number"
          ? Number(value)
          : type === "boolean"
            ? value === "true"
            : value;
    rows[rowIndex] = row;
    setDocument({ ...document, rows });
    setConfirmed(false);
  }
  const selectedRow = document?.rows[rowIndex];
  const labelForStatus = (status: ImportDraft["status"]) =>
    ({
      extracting: "正在提取",
      draft: "待核对",
      failed: "提取失败，待处理",
      confirmed: "已确认入库",
      dismissed: "已排除",
    })[status];
  return (
    <section className="import-panel">
      <div className="import-heading">
        <div>
          <h3>上传原始业务文件</h3>
          <p>先核对字段及来源，再进入金额计算。所有提取结果都需要人工确认。</p>
        </div>
      </div>
      <div className="import-upload">
        <label>
          材料类型
          <select
            aria-label="导入材料类型"
            value={kind}
            onChange={(e) => setKind(e.target.value as DocumentKind)}
          >
            {Object.entries(documentLabels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label
          className={
            "upload-button " + (busy || role !== "analyst" ? "disabled" : "")
          }
        >
          <Upload size={16} />
          {busy ? "正在提取，请稍候…" : "选择原文件"}
          <input
            aria-label="上传原始业务文件"
            type="file"
            accept=".pdf,.png,.jpg,.jpeg,.xlsx,.csv"
            disabled={busy || role !== "analyst"}
            onChange={(e) => {
              upload(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
        </label>
      </div>
      <p className="help">
        PDF / 扫描件 / 图片 / Excel / CSV，单文件 4 MB，PDF 最多 5
        页。提取在本机完成；接收新文件会暂停旧审批。
      </p>
      {error && (
        <p className="import-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="help" role="status">
          {notice}
        </p>
      )}
      {imports.map((d) => (
        <button
          key={d.id}
          className="document-row"
          disabled={d.status === "extracting"}
          onClick={() => open(d)}
        >
          <FileText size={19} />
          <div>
            <strong>{d.name}</strong>
            <span>
              {documentLabels[d.suggested.kind]} · {labelForStatus(d.status)}
            </span>
          </div>
          <span
            className={
              "badge " +
              (["confirmed", "dismissed"].includes(d.status) ? "good" : "amber")
            }
          >
            {labelForStatus(d.status)}
          </span>
        </button>
      ))}
      {draft && document && (
        <dialog
          ref={(node) => {
            if (node && !node.open) node.showModal();
          }}
          onCancel={() => {
            if (!busy) setDraft(undefined);
          }}
          className="desk-dialog import-dialog"
          aria-label="核对文件提取结果"
        >
          <div className="dialog-heading">
            <div>
              <p className="eyebrow">DOCUMENT REVIEW</p>
              <h2>{draft.name}</h2>
              <p className="help">
                {labelForStatus(draft.status)} · 原文件和修改记录会保留
              </p>
            </div>
            <button
              className="icon"
              aria-label="关闭文件核对"
              disabled={busy}
              onClick={() => setDraft(undefined)}
            >
              <X />
            </button>
          </div>
          <div className="import-columns">
            <section className="original-pane">
              <h3>原始文件</h3>
              {sourceUrl && (
                <>
                  <a
                    className="secondary"
                    href={sourceUrl}
                    download={draft.name}
                  >
                    <Download size={15} />
                    下载原文件
                  </a>
                  {draft.mime === "application/pdf" ? (
                    <iframe title="PDF 原文预览" src={sourceUrl} />
                  ) : draft.mime.startsWith("image/") ? (
                    <img alt="上传的原始凭证" src={sourceUrl} />
                  ) : null}
                </>
              )}
              <details
                open={
                  !draft.mime.includes("pdf") &&
                  !draft.mime.startsWith("image/")
                }
              >
                <summary>提取的原文与位置</summary>
                <div className="source-transcript">
                  {draft.sourceText.map((line, i) => (
                    <div key={i}>
                      <strong>{line.location}</strong>
                      <p>{line.text}</p>
                    </div>
                  ))}
                </div>
              </details>
              <code className="full-hash">
                原文件 SHA-256 {draft.sourceHash}
              </code>
            </section>
            <section className="extracted-pane">
              <h3>核对提取结果</h3>
              <p className="help">
                金额统一显示为“分”。空白表示未识别；可以修正或补录，修改会被记录。
              </p>
              {draft.error && (
                <p className="import-error" role="alert">
                  {draft.error}
                </p>
              )}
              {draft.warnings.length > 0 && (
                <details open>
                  <summary>
                    需要注意的提取结果（{draft.warnings.length}）
                  </summary>
                  <ul>
                    {draft.warnings.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                </details>
              )}
              {draft.status === "draft" && (
                <>
                  <div className="form-pair">
                    <label>
                      材料类型
                      <select
                        value={document.kind}
                        onChange={(e) => {
                          setDocument({
                            ...document,
                            kind: e.target.value as DocumentKind,
                          });
                          setConfirmed(false);
                        }}
                      >
                        {Object.entries(documentLabels).map(([v, l]) => (
                          <option value={v} key={v}>
                            {l}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      签发日期
                      <input
                        aria-label="核对签发日期"
                        type="date"
                        value={document.issuedAt}
                        onChange={(e) => {
                          setDocument({
                            ...document,
                            issuedAt: e.target.value,
                          });
                          setConfirmed(false);
                        }}
                      />
                    </label>
                  </div>
                  <label>
                    保存为
                    <select
                      aria-label="材料保存方式"
                      value={document.id}
                      onChange={(e) => {
                        setDocument({ ...document, id: e.target.value });
                        setConfirmed(false);
                      }}
                    >
                      <option value={draft.suggested.id}>新增材料</option>
                      {record.documents.map((d) => (
                        <option value={d.id} key={d.id}>
                          替换当前：{d.name}（保留历史）
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="row-toolbar">
                    <label>
                      记录行
                      <select
                        aria-label="核对记录行"
                        value={rowIndex}
                        onChange={(e) => setRowIndex(Number(e.target.value))}
                      >
                        {document.rows.map((r, i) => (
                          <option value={i} key={i}>
                            第 {i + 1} 行 · {r.invoiceNumber || "待填写发票号"}
                          </option>
                        ))}
                      </select>
                    </label>
                    <button
                      onClick={() => {
                        setDocument({
                          ...document,
                          rows: [...document.rows, { invoiceNumber: "" }],
                        });
                        setRowIndex(document.rows.length);
                        setConfirmed(false);
                      }}
                      disabled={document.rows.length >= 100}
                    >
                      添加一行
                    </button>
                    <button
                      disabled={document.rows.length <= 1}
                      onClick={() => {
                        setDocument({
                          ...document,
                          rows: document.rows.filter((_, i) => i !== rowIndex),
                        });
                        setRowIndex(0);
                        setConfirmed(false);
                      }}
                    >
                      移除此行
                    </button>
                  </div>
                  <div className="extracted-fields">
                    {fields
                      .filter((f) => relevant[document.kind].includes(f.key))
                      .map((f) => {
                        const origin = draft.fields.find(
                          (p) => p.row === rowIndex + 1 && p.field === f.key,
                        );
                        return (
                          <label key={f.key}>
                            {f.label}
                            {f.type === "boolean" ? (
                              <select
                                aria-label={"核对" + f.label}
                                value={
                                  selectedRow?.[f.key] === undefined
                                    ? ""
                                    : String(selectedRow[f.key])
                                }
                                onChange={(e) =>
                                  setField(f.key, e.target.value, f.type)
                                }
                              >
                                <option value="">未确认</option>
                                <option value="true">是</option>
                                <option value="false">否</option>
                              </select>
                            ) : (
                              <input
                                aria-label={"核对" + f.label}
                                type={f.type ?? "text"}
                                step={f.type === "number" ? "1" : undefined}
                                value={
                                  selectedRow?.[f.key] === undefined
                                    ? ""
                                    : String(selectedRow[f.key])
                                }
                                onChange={(e) =>
                                  setField(f.key, e.target.value, f.type)
                                }
                              />
                            )}
                            <small>
                              {origin
                                ? `${origin.location} · ${origin.method === "ocr" ? "OCR，待核对" : "提取，待核对"} · 原文：${origin.quote}`
                                : "未提取到来源，需要人工补录"}
                            </small>
                          </label>
                        );
                      })}
                  </div>
                </>
              )}
              <label>
                核对或排除说明
                <textarea
                  aria-label="文件核对说明"
                  rows={3}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="说明核对依据或排除该文件的原因，至少 5 个字符"
                />
              </label>
              {role === "analyst" && draft.status === "draft" && (
                <>
                  <label className="confirm-check">
                    <input
                      type="checkbox"
                      checked={confirmed}
                      onChange={(e) => setConfirmed(e.target.checked)}
                    />
                    我已对照原文件逐项核对所有记录行；人工确认不代表来源真实性已验证。
                  </label>
                  <button
                    className="primary"
                    disabled={
                      busy ||
                      !confirmed ||
                      reason.trim().length < 5 ||
                      !document.issuedAt ||
                      document.rows.some((r) => !r.invoiceNumber.trim())
                    }
                    onClick={() =>
                      act(async () => {
                        await api("/imports/" + draft.id + "/confirm", "POST", {
                          version: record.version,
                          document,
                          confirmed: true,
                          reason,
                        });
                        await onChanged();
                        await refresh();
                        setDraft(undefined);
                        setNotice("字段已确认入库，案件已重新核算。");
                      })
                    }
                  >
                    <CheckCircle2 size={16} />
                    确认全部记录并入库
                  </button>
                </>
              )}
              {role === "reviewer" &&
                ["failed", "draft"].includes(draft.status) && (
                  <button
                    className="secondary"
                    disabled={busy || reason.trim().length < 5}
                    onClick={() =>
                      act(async () => {
                        await api("/imports/" + draft.id + "/dismiss", "POST", {
                          version: record.version,
                          reason,
                        });
                        await onChanged();
                        await refresh();
                        setDraft(undefined);
                      })
                    }
                  >
                    排除此文件并记录原因
                  </button>
                )}
              {error && (
                <p className="import-error" role="alert">
                  {error}
                </p>
              )}
            </section>
          </div>
        </dialog>
      )}
    </section>
  );
}

export function InvoiceBalances({
  record,
  token,
  editable,
  onChanged,
}: {
  record: MonitoredCase;
  token: string;
  editable: boolean;
  onChanged: () => Promise<void>;
}) {
  const [amount, setAmount] = useState(String(record.requestedMinor / 100)),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  useEffect(
    () => setAmount(String(record.requestedMinor / 100)),
    [record.requestedMinor],
  );
  const money = (v: number) =>
    new Intl.NumberFormat("zh-CN", {
      style: "currency",
      currency: record.currency,
    }).format(v / 100);
  return (
    <section className="balance-panel">
      <div>
        <h3>发票金额核算</h3>
        <p className="help">
          可融资应收 =
          已验收金额与扣除贷项后的发票金额取较小值，再扣除净收款。退款必须对应原收款凭证。
        </p>
      </div>
      <div className="balance-scroll">
        <table>
          <thead>
            <tr>
              {[
                "发票",
                "原金额",
                "已验收",
                "贷项",
                "已收款",
                "退款",
                "未结清",
                "可融资应收",
              ].map((h) => (
                <th key={h}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {record.assessment.balances?.map((b, i) => (
              <tr key={i}>
                <td>{b.invoiceNumber}</td>
                {[
                  b.invoicedMinor,
                  b.deliveredMinor,
                  b.creditedMinor,
                  b.paidMinor,
                  b.refundedMinor,
                  b.outstandingMinor,
                  b.eligibleMinor,
                ].map((v, j) => (
                  <td key={j}>
                    {!b.paymentKnown && j >= 3 ? "待核实" : money(v)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="balance-footer">
        <strong>
          当前规则上限：
          {money(
            Math.floor((record.assessment.eligibleReceivableMinor ?? 0) * 0.8),
          )}
        </strong>
        <span>待处理冲突或未核对文件仍会阻止审批</span>
      </div>
      {editable && (
        <form
          className="request-adjust"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError("");
            try {
              const r = await fetch(
                "/api/monitor/cases/" + record.id + "/request",
                {
                  method: "PATCH",
                  headers: {
                    Authorization: "Bearer " + token,
                    "Content-Type": "application/json",
                  },
                  body: JSON.stringify({
                    version: record.version,
                    requestedMinor: Math.round(Number(amount) * 100),
                    reason: "按当前应收核算结果调整融资申请金额",
                  }),
                },
              );
              const body = await r.json();
              if (!r.ok) throw new Error(body.error);
              await onChanged();
            } catch (e) {
              setError(e instanceof Error ? e.message : "调整失败");
            } finally {
              setBusy(false);
            }
          }}
        >
          <label>
            调整申请金额（{record.currency}）
            <input
              aria-label="调整申请金额"
              type="number"
              step="0.01"
              min="0.01"
              required
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </label>
          <button className="secondary" disabled={busy}>
            保存并重新核验
          </button>
        </form>
      )}
      {error && (
        <p className="import-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
