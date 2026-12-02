import ImportPanel, { InvoiceBalances } from "./ImportPanel";
import { useEffect, useState, type FormEvent } from "react";
import {
  ShieldCheck,
  FileText,
  Search,
  RefreshCw,
  Download,
  Plus,
  X,
  AlertTriangle,
  CheckCircle2,
  Clock3,
  ChevronRight,
  LockKeyhole,
  Upload,
  ArrowUpRight,
} from "lucide-react";
import {
  documentLabels,
  type MonitoredCase,
  type CaseEvent,
  type SourceDocument,
  type EvidenceReference,
  type StoredDocument,
} from "@rwa-sentinel/shared";
import "./monitor.css";

const money = (minor: number, currency: string) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    maximumFractionDigits: 2,
  }).format(minor / 100);
const date = (value: string) =>
  new Date(value).toLocaleString("zh-CN", { hour12: false });
const status = (c: MonitoredCase) =>
  c.approval?.state === "active"
    ? "已批准"
    : c.assessment.outcome === "blocked"
      ? "发现冲突"
      : c.assessment.outcome === "review"
        ? "需要补件"
        : "等待审核";
const tone = (c: MonitoredCase) =>
  c.approval?.state === "active"
    ? "good"
    : c.assessment.outcome === "blocked"
      ? "danger"
      : "amber";
const fieldLabels: Record<string, string> = {
  invoiceNumber: "发票号",
  recordId: "分笔凭证编号",
  relatedRecordId: "原收款编号",
  paidAmountMinor: "累计已收款（分）",
  seller: "卖方",
  buyer: "买方",
  currency: "币种",
  amountMinor: "金额",
  orderNumber: "订单号",
  dueDate: "到期日期",
  accepted: "已验收",
  invoicesPaid: "已付款笔数",
  latePayments: "逾期笔数",
  issuedAt: "签发日期",
};
const eventNames: Record<string, string> = {
  case_created: "创建案件",
  evidence_updated: "证据更新与重新核验",
  monitor_reassessment: "监测触发重新审核",
  review_approved: "审核通过",
  changes_requested: "要求补充材料",
  source_received: "接收原文件并暂停旧审批",
  source_dismissed: "审核员排除文件",
  request_adjusted: "调整融资申请金额",
};
function download(value: unknown, name: string) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function MonitorApp() {
  const [role, setRole] = useState<"analyst" | "reviewer">("analyst");
  const [keys, setKeys] = useState({ analyst: "", reviewer: "" });
  const [connected, setConnected] = useState(false);
  const [settings, setSettings] = useState(true);
  const [cases, setCases] = useState<MonitoredCase[]>([]);
  const [selected, setSelected] = useState("");
  const [events, setEvents] = useState<CaseEvent[]>([]);
  const [tab, setTab] = useState<"findings" | "evidence" | "history">(
    "findings",
  );
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [newCase, setNewCase] = useState(false);
  const [reason, setReason] = useState("");
  const [source, setSource] = useState<{
    document: StoredDocument;
    reference?: EvidenceReference;
  }>();
  const current = cases.find((c) => c.id === selected);
  const token = keys[role];
  async function api(path: string, method = "GET", body?: unknown) {
    const response = await fetch("/api/monitor" + path, {
      method,
      headers: {
        Authorization: "Bearer " + token,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? "请求失败");
    return result;
  }
  async function load(selectId?: string) {
    const result = await api("/cases");
    setCases(result.cases);
    if (selectId) setSelected(selectId);
    else if (!selected && result.cases[0]) setSelected(result.cases[0].id);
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
    if (!connected) return;
    const timer = setInterval(() => {
      load().catch((e) => setError(e.message));
    }, 15000);
    return () => clearInterval(timer);
  }, [connected, token, selected]);
  useEffect(() => {
    if (!connected || !current) return;
    let live = true;
    api("/cases/" + current.id + "/history")
      .then((r) => {
        if (live) setEvents(r.events);
      })
      .catch((e) => {
        if (live) setError(e.message);
      });
    return () => {
      live = false;
    };
  }, [connected, token, current?.id, current?.version]);
  const filtered = cases.filter(
    (c) =>
      c.title.toLowerCase().includes(search.toLowerCase()) &&
      (filter === "all" ||
        (filter === "open"
          ? c.reviewTask.state === "open"
          : c.approval?.state === "active")),
  );
  async function connect(e: FormEvent) {
    e.preventDefault();
    await act(async () => {
      const session = await api("/session");
      if (session.role !== role) throw new Error("密钥角色与当前选择不一致。");
      await load();
      setConnected(true);
      setSettings(false);
      setNotice("已连接本地工作区。");
    });
  }
  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    await act(async () => {
      const c = await api("/cases", "POST", {
        title: form.get("title"),
        requestedMinor: Math.round(Number(form.get("amount")) * 100),
        currency: form.get("currency"),
        synthetic: false,
      });
      setNewCase(false);
      await load(c.id);
      setTab("evidence");
    });
  }
  async function upload(file?: File) {
    if (!file || !current) return;
    await act(async () => {
      if (file.size > 1_000_000) throw new Error("JSON 文件不能超过 1 MB。");
      let data: unknown;
      try {
        data = JSON.parse(await file.text());
      } catch {
        throw new Error("文件不是有效 JSON。请下载材料模板。");
      }
      const documents = Array.isArray(data)
        ? data
        : (data as { documents?: unknown })?.documents;
      if (!Array.isArray(documents))
        throw new Error("JSON 需要包含 documents 数组。");
      await api("/cases/" + current.id + "/evidence", "PUT", {
        version: current.version,
        documents,
      });
      await load(current.id);
      setTab("findings");
      setNotice("材料已保存。服务端已重新核验相关案件。");
    });
  }
  async function review(action: "approve" | "request_changes") {
    if (!current) return;
    await act(async () => {
      await api("/cases/" + current.id + "/review", "POST", {
        version: current.version,
        action,
        reason,
      });
      await load(current.id);
      setReason("");
      setNotice(
        action === "approve"
          ? "审核已记录，仅对当前证据版本有效。"
          : "补件任务已记录，现有审批已失效。",
      );
    });
  }
  async function updateSynthetic(shortfall: boolean) {
    if (!current) return;
    await act(async () => {
      const invoice = current.documents.find((d) => d.kind === "invoice");
      const delivery = current.documents.find((d) => d.kind === "delivery");
      if (!invoice || !delivery) throw new Error("此案例缺少发票或交付凭证。");
      const { digest, receivedAt, ...document } = delivery;
      document.rows = document.rows.map((row) => ({
        ...row,
        amountMinor: Math.round(
          (invoice.rows.find((r) => r.invoiceNumber === row.invoiceNumber)
            ?.amountMinor ?? 0) * (shortfall ? 0.8 : 1),
        ),
      }));
      await api("/cases/" + current.id + "/evidence", "PUT", {
        version: current.version,
        documents: [document],
      });
      await load(current.id);
      setTab("findings");
      setNotice(
        shortfall
          ? "交付证据已更新，查看冲突及旧审批失效记录。"
          : "已提交修正材料，仍需审核员重新批准。",
      );
    });
  }
  function openReference(reference: EvidenceReference) {
    const doc = cases
      .find((c) => c.id === reference.caseId)
      ?.documents.find((d) => d.id === reference.documentId);
    if (doc) setSource({ document: doc, reference });
  }
  return (
    <div className="sentinel">
      <header className="desk-header">
        <a className="desk-brand" href="/">
          <span>
            <ShieldCheck size={23} />
          </span>
          <div>
            <strong>RWA SENTINEL</strong>
            <small>证据核验与持续监测</small>
          </div>
        </a>
        <div className="header-end">
          <span className="local-tag">本地试用 · 不执行资金操作</span>
          <a href="?view=legacy" className="legacy-link">
            原版链上演示 <ArrowUpRight size={15} />
          </a>
          <button className="quiet" onClick={() => setSettings(!settings)}>
            <LockKeyhole size={16} />
            {connected
              ? role === "analyst"
                ? "材料录入员"
                : "审核员"
              : "连接工作区"}
          </button>
        </div>
      </header>
      {settings && (
        <form className="access-panel" onSubmit={connect}>
          <div>
            <strong>连接本地工作区</strong>
            <p>
              运行 npm run desk
              后，在终端取得两个角色的访问密钥。密钥仅保存在当前页面内存。
            </p>
          </div>
          <label>
            角色
            <select
              aria-label="角色"
              value={role}
              onChange={(e) => {
                setRole(e.target.value as typeof role);
                setConnected(false);
              }}
            >
              <option value="analyst">材料录入员</option>
              <option value="reviewer">审核员</option>
            </select>
          </label>
          <label>
            访问密钥
            <input
              type="password"
              autoComplete="off"
              value={token}
              onChange={(e) => {
                setKeys({ ...keys, [role]: e.target.value });
                setConnected(false);
              }}
              placeholder="粘贴当前角色密钥"
              required
            />
          </label>
          <button className="primary" disabled={busy}>
            连接
          </button>
        </form>
      )}
      <div className="desk-shell">
        <aside className="case-sidebar">
          <div className="sidebar-title">
            <h2>案件工作区</h2>
            <button
              title="刷新案件"
              aria-label="刷新案件"
              className="icon"
              disabled={!connected || busy}
              onClick={() => act(() => load())}
            >
              <RefreshCw size={17} />
            </button>
          </div>
          <label className="search">
            <Search size={17} />
            <input
              aria-label="搜索案件"
              placeholder="搜索案件名称"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          <div className="case-filters">
            {[
              ["all", "全部"],
              ["open", "待处理"],
              ["approved", "已批准"],
            ].map(([value, label]) => (
              <button
                key={value}
                className={filter === value ? "chosen" : ""}
                onClick={() => setFilter(value!)}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="case-list">
            {filtered.map((c) => (
              <button
                key={c.id}
                className={"case-card " + (selected === c.id ? "selected" : "")}
                onClick={() => {
                  setSelected(c.id);
                  setReason("");
                  setTab("findings");
                }}
              >
                <div>
                  <span className={"badge " + tone(c)}>{status(c)}</span>
                  <small>v{c.evidenceRevision}</small>
                </div>
                <strong>{c.title}</strong>
                <span>{money(c.requestedMinor, c.currency)}</span>
                <small>
                  {c.documents.length} 份材料 · {c.assessment.findings.length}{" "}
                  项待处理
                </small>
              </button>
            ))}
            {!filtered.length && (
              <p className="sidebar-empty">
                {connected ? "暂无匹配案件" : "连接后查看案件"}
              </p>
            )}
          </div>
          <button
            className="new-case"
            disabled={!connected || role !== "analyst" || busy}
            onClick={() => setNewCase(true)}
          >
            <Plus size={17} />
            新建案件
          </button>
        </aside>
        <main className="desk-main">
          <div aria-live="polite">
            {error && (
              <div className="message error" role="alert">
                <AlertTriangle size={18} />
                {error}
                <button aria-label="关闭错误" onClick={() => setError("")}>
                  <X size={16} />
                </button>
              </div>
            )}
            {notice && (
              <div className="message success">
                <CheckCircle2 size={18} />
                {notice}
              </div>
            )}
          </div>
          <section className="workspace-intro">
            <div>
              <p className="eyebrow">EVIDENCE OPERATIONS</p>
              <h1>让每一次审批，都有当前证据支持。</h1>
              <p>
                核对材料之间的关系，跟踪变化，并将需要判断的问题交给审核员。
              </p>
            </div>
            <div className="desk-metrics">
              <div>
                <strong>{cases.length}</strong>
                <span>案件</span>
              </div>
              <div>
                <strong>
                  {cases.filter((c) => c.reviewTask.state === "open").length}
                </strong>
                <span>待复核</span>
              </div>
              <div>
                <strong>
                  {
                    cases.filter((c) => c.approval?.state === "invalidated")
                      .length
                  }
                </strong>
                <span>审批已失效</span>
              </div>
            </div>
          </section>
          {connected && role === "analyst" && (
            <section className="sample-strip">
              <span>合成案例体验</span>
              {[
                ["consistent", "材料一致"],
                ["conflict", "金额冲突"],
                ["duplicate", "跨案件重复"],
              ].map(([scenario, label]) => (
                <button
                  key={scenario}
                  disabled={busy}
                  onClick={() =>
                    act(async () => {
                      const c = await api("/examples", "POST", { scenario });
                      await load(c.id);
                      setTab("findings");
                    })
                  }
                >
                  {label}
                  <Plus size={14} />
                </button>
              ))}
            </section>
          )}
          {!current ? (
            <section className="empty-desk">
              <FileText size={42} />
              <h2>
                {connected
                  ? "从一笔融资案件开始"
                  : "你的案件、证据和审核记录，放在一起。"}
              </h2>
              <p>
                {connected
                  ? "创建案件并上传结构化材料，或载入上方合成案例体验完整流程。"
                  : "连接本地工作区后，查看材料冲突、补件任务和审批变化。"}
              </p>
              <div className="empty-steps">
                <span>录入四类证据</span>
                <ChevronRight size={18} />
                <span>交叉核验</span>
                <ChevronRight size={18} />
                <span>人工审核与持续监测</span>
              </div>
            </section>
          ) : (
            <>
              <section className="case-heading">
                <div>
                  <div className="case-kicker">
                    <span className={"badge " + tone(current)}>
                      {status(current)}
                    </span>
                    <span>
                      {current.synthetic ? "合成案例" : "用户提交材料"} ·
                      证据版本 {current.evidenceRevision}
                    </span>
                  </div>
                  <h2>{current.title}</h2>
                  <p>
                    申请 {money(current.requestedMinor, current.currency)}{" "}
                    <span>最近更新 {date(current.updatedAt)}</span>
                  </p>
                </div>
                <button
                  className="secondary"
                  disabled={busy || !connected}
                  onClick={() =>
                    act(async () =>
                      download(
                        await api("/cases/" + current.id + "/receipt"),
                        "sentinel-" + current.id + ".json",
                      ),
                    )
                  }
                >
                  <Download size={16} />
                  导出审计回执
                </button>
              </section>
              {current.approval?.state === "invalidated" && (
                <div className="invalidated">
                  <AlertTriangle size={20} />
                  <div>
                    <strong>旧审批已失效，当前有效授权额度为 0。</strong>
                    <p>
                      {current.approval.invalidationReason} 原审批时间：
                      {date(current.approval.approvedAt)}
                    </p>
                  </div>
                </div>
              )}
              {(current.pendingImports?.length ?? 0) > 0 && <div className="invalidated"><AlertTriangle size={20}/><div><strong>有 {current.pendingImports!.length} 份原文件待核对，当前不能批准。</strong><button className="secondary" onClick={() => setTab("evidence")}>查看待核对材料</button></div></div>}
              <div className="case-summary">
                <section>
                  <span>证据覆盖</span>
                  <strong>
                    {
                      current.assessment.coverage.filter((c) => c.present)
                        .length
                    }{" "}
                    / 4 类
                  </strong>
                  <div className="coverage">
                    {current.assessment.coverage.map((c) => (
                      <span key={c.kind} className={c.present ? "present" : ""}>
                        {c.present ? "✓" : "—"} {documentLabels[c.kind]}
                      </span>
                    ))}
                  </div>
                </section>
                <section>
                  <span>当前核验</span>
                  <strong>
                    {current.assessment.outcome === "ready"
                      ? "材料一致"
                      : current.assessment.outcome === "blocked"
                        ? "存在阻断问题"
                        : "证据尚不充分"}
                  </strong>
                  <p>
                    {current.assessment.findings.length} 项待处理 ·{" "}
                    {date(current.assessment.checkedAt)}
                  </p>
                </section>
                <section>
                  <span>当前有效审核额度</span>
                  <strong>
                    {money(
                      current.approval?.state === "active"
                        ? current.approval.capMinor
                        : 0,
                      current.currency,
                    )}
                  </strong>
                  <p>仅记录本地审核结果，不转移资金</p>
                </section>
              </div>
              <InvoiceBalances key={current.id} record={current} token={token} editable={connected && role === "analyst"} onChanged={() => load(current.id)} />
              <div className="case-body">
                <section className="evidence-pane">
                  <div className="desk-tabs">
                    {[
                      ["findings", "核验发现"],
                      ["evidence", "原始材料"],
                      ["history", "变更记录"],
                    ].map(([value, label]) => (
                      <button
                        key={value}
                        className={tab === value ? "active" : ""}
                        onClick={() => setTab(value as typeof tab)}
                      >
                        {label}
                        {value === "findings" && (
                          <span>{current.assessment.findings.length}</span>
                        )}
                      </button>
                    ))}
                  </div>
                  {tab === "findings" && (
                    <div className="findings">
                      {current.assessment.findings.length ? (
                        current.assessment.findings.map((f, i) => (
                          <article className="finding" key={i}>
                            <div className="finding-title">
                              <span
                                className={
                                  "finding-icon " +
                                  (f.severity === "block" ? "danger" : "amber")
                                }
                              >
                                {f.severity === "block" ? (
                                  <AlertTriangle size={18} />
                                ) : (
                                  <Clock3 size={18} />
                                )}
                              </span>
                              <h3>{f.title}</h3>
                              <small>
                                {f.severity === "block"
                                  ? "需解决后再审批"
                                  : "需补充或澄清"}
                              </small>
                            </div>
                            <p>{f.detail}</p>
                            {f.references.length > 0 && (
                              <div className="source-refs">
                                {f.references.map((r, j) => (
                                  <button
                                    key={j}
                                    onClick={() => openReference(r)}
                                  >
                                    <FileText size={14} />
                                    <span>
                                      {r.documentName} · 第 {r.row} 行 ·{" "}
                                      {fieldLabels[r.field] ?? r.field}
                                      <strong>
                                        {r.field === "amountMinor" &&
                                        Number.isFinite(Number(r.value))
                                          ? money(
                                              Number(r.value),
                                              cases.find(
                                                (c) => c.id === r.caseId,
                                              )?.currency ?? current.currency,
                                            )
                                          : r.value}
                                      </strong>
                                    </span>
                                    <ChevronRight size={15} />
                                  </button>
                                ))}
                              </div>
                            )}
                          </article>
                        ))
                      ) : (
                        <div className="clear-state">
                          <CheckCircle2 size={34} />
                          <h3>已提交材料通过一致性检查</h3>
                          <p>
                            金额、主体、订单关联、验收及付款统计满足当前规则。仍需审核员确认，且不代表商业真实性或信用风险已获验证。
                          </p>
                        </div>
                      )}
                    </div>
                  )}
                  {tab === "evidence" && (
                    <div className="documents-pane">
                      {connected && <ImportPanel key={current.id} record={current} token={token} role={role} onChanged={() => load(current.id)} />}
                      <div className="document-actions">
                        <button
                          className="secondary"
                          disabled={busy || !connected}
                          onClick={() =>
                            act(async () =>
                              download(
                                await api("/example"),
                                "sentinel-evidence-template.json",
                              ),
                            )
                          }
                        >
                          <Download size={15} />
                          JSON 模板
                        </button>
                        <label
                          className={
                            "upload-button " +
                            (role !== "analyst" || !connected || busy
                              ? "disabled"
                              : "")
                          }
                        >
                          <Upload size={15} />
                          上传材料
                          <input
                            aria-label="上传结构化证据 JSON"
                            type="file"
                            accept=".json,application/json"
                            disabled={busy || role !== "analyst" || !connected}
                            onChange={(e) => {
                              upload(e.target.files?.[0]);
                              e.target.value = "";
                            }}
                          />
                        </label>
                      </div>
                      <p className="help">
                        支持结构化 JSON，金额使用最小货币单位（分）。相同文档 ID
                        更新该材料；不同 ID 添加材料。原文件可在上方导入；下方保留结构化 JSON 批量录入。
                      </p>
                      {current.documents.map((d) => (
                        <button
                          className="document-row"
                          key={d.id}
                          onClick={() => setSource({ document: d })}
                        >
                          <FileText size={21} />
                          <div>
                            <strong>{d.name}</strong>
                            <span>
                              {documentLabels[d.kind]} · {d.rows.length} 行 ·
                              签发 {d.issuedAt}
                            </span>
                            <code>SHA-256 {d.digest.slice(0, 20)}…</code>
                          </div>
                          <ChevronRight size={17} />
                        </button>
                      ))}
                      {!current.documents.length && (
                        <p className="help">
                          尚未提交材料。下载模板后填写并上传。
                        </p>
                      )}
                    </div>
                  )}
                  {tab === "history" && (
                    <ol className="timeline">
                      {[...events].reverse().map((e) => (
                        <li key={e.sequence}>
                          <span className="timeline-dot" />
                          <div>
                            <strong>{eventNames[e.kind] ?? e.kind}</strong>
                            <span>
                              {date(e.at)} · {e.actor} · 证据 v
                              {e.snapshot.evidenceRevision}
                            </span>
                            <p>{e.reason}</p>
                            <code title={e.hash}>
                              审计摘要 {e.hash.slice(0, 24)}…
                            </code>
                          </div>
                        </li>
                      ))}
                    </ol>
                  )}
                </section>
                <aside className="review-pane">
                  <p className="eyebrow">REVIEW TASK</p>
                  <h3>
                    {current.reviewTask.state === "resolved"
                      ? "当前版本已审核"
                      : "待人工复核"}
                  </h3>
                  <p>{current.reviewTask.reason}</p>
                  {current.reviewTask.assignee && (
                    <p className="help">
                      审核员：{current.reviewTask.assignee}
                    </p>
                  )}
                  <label>
                    审核说明
                    <textarea
                      rows={4}
                      value={reason}
                      disabled={role !== "reviewer" || !connected}
                      onChange={(e) => setReason(e.target.value)}
                      placeholder="说明审核依据，或需要补充的材料（至少 5 个字符）"
                    />
                  </label>
                  <button
                    className="primary"
                    disabled={
                      busy ||
                      !connected ||
                      role !== "reviewer" ||
                      reason.trim().length < 5 ||
                      current.assessment.outcome !== "ready" ||
                      current.approval?.state === "active"
                    }
                    onClick={() => review("approve")}
                  >
                    <CheckCircle2 size={16} />
                    批准当前版本
                  </button>
                  <button
                    className="secondary"
                    disabled={
                      busy ||
                      !connected ||
                      role !== "reviewer" ||
                      reason.trim().length < 5
                    }
                    onClick={() => review("request_changes")}
                  >
                    要求补充材料
                  </button>
                  {role !== "reviewer" && (
                    <p className="help">
                      请在右上角切换审核员并连接。材料录入员不能批准案件。
                    </p>
                  )}
                  <div className="review-policy">
                    <ShieldCheck size={17} />
                    <p>
                      新材料、关联重复案件或证据过期会使旧审批失效。修正材料后也需要重新批准。
                    </p>
                  </div>
                  {current.synthetic && role === "analyst" && (
                    <details className="scenario-controls">
                      <summary>模拟新证据到达</summary>
                      <p className="help">仅对当前合成案例提交材料变更。</p>
                      <button
                        disabled={busy || !connected}
                        onClick={() => updateSynthetic(true)}
                      >
                        交付金额减少 20%
                      </button>
                      <button
                        disabled={busy || !connected}
                        onClick={() => updateSynthetic(false)}
                      >
                        提交金额修正凭证
                      </button>
                    </details>
                  )}
                </aside>
              </div>
              <p className="scope-note">
                核验范围：本工作区材料一致性与重复申请。未核实来源真实性，未覆盖其他平台融资。服务运行时每分钟检查时效，页面每
                15 秒刷新；没有外部数据订阅。
              </p>
            </>
          )}
        </main>
      </div>
      {newCase && (
        <dialog
          ref={(node) => {
            if (node && !node.open) node.showModal();
          }}
          onCancel={() => setNewCase(false)}
          className="desk-dialog"
          aria-labelledby="new-case-title"
        >
          <form onSubmit={create}>
            <div className="dialog-heading">
              <h2 id="new-case-title">新建融资案件</h2>
              <button
                type="button"
                className="icon"
                aria-label="关闭新建案件"
                onClick={() => setNewCase(false)}
              >
                <X />
              </button>
            </div>
            <label>
              案件名称
              <input
                name="title"
                required
                maxLength={200}
                placeholder="例如：海港零件 12 月应收款"
              />
            </label>
            <div className="form-pair">
              <label>
                申请金额
                <input
                  name="amount"
                  type="number"
                  min="0.01"
                  step="0.01"
                  max="1000000000"
                  required
                />
              </label>
              <label>
                币种
                <select name="currency">
                  <option>USD</option>
                  <option>CNY</option>
                  <option>EUR</option>
                </select>
              </label>
            </div>
            <p className="help">
              创建后上传四类结构化材料。此工作区不执行资金操作。
            </p>
            <button className="primary" disabled={busy}>
              创建案件
            </button>
          </form>
        </dialog>
      )}
      {source && (
        <dialog
          ref={(node) => {
            if (node && !node.open) node.showModal();
          }}
          onCancel={() => setSource(undefined)}
          className="desk-dialog source-dialog"
          aria-labelledby="source-title"
        >
          <div className="dialog-heading">
            <div>
              <p className="eyebrow">SOURCE EVIDENCE</p>
              <h2 id="source-title">{source.document.name}</h2>
            </div>
            <button
              className="icon"
              aria-label="关闭材料"
              onClick={() => setSource(undefined)}
            >
              <X />
            </button>
          </div>
          <p>
            签发 {source.document.issuedAt} · 接收{" "}
            {date(source.document.receivedAt)}
          </p>
          <code className="full-hash">SHA-256 {source.document.digest}</code>
          {source.document.rows.map((r, i) => (
            <section
              key={i}
              className={
                "source-record " +
                (source.reference?.row === i + 1 ? "highlight" : "")
              }
            >
              <h3>第 {i + 1} 行</h3>
              <dl>
                {Object.entries(r).map(([k, v]) => (
                  <div
                    key={k}
                    className={
                      source.reference?.field === k ? "focus-field" : ""
                    }
                  >
                    <dt>
                      {fieldLabels[k] ?? k}
                      {k === "amountMinor" ? "（分）" : ""}
                    </dt>
                    <dd>{String(v)}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </dialog>
      )}
      {(newCase || source) && (
        <div
          className="dialog-backdrop"
          onClick={() => {
            setNewCase(false);
            setSource(undefined);
          }}
        />
      )}
    </div>
  );
}
