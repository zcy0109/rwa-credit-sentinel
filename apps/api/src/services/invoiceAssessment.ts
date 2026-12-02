import { createHash } from "node:crypto";
import {
  documentLabels,
  type Assessment,
  type DocumentKind,
  type EvidenceReference,
  type EvidenceRow,
  type Finding,
  type InvoiceBalance,
  type MonitoredCase,
  type StoredDocument,
} from "@rwa-sentinel/shared";
const key = (s: string | undefined) =>
  (s ?? "").normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
const labels: Record<string, string> = {
  seller: "卖方",
  buyer: "买方",
  currency: "币种",
  amountMinor: "金额",
  orderNumber: "订单号",
  dueDate: "到期日期",
};
type Entry = { doc: StoredDocument; row: EvidenceRow; i: number };
const entries = (c: MonitoredCase, kind: DocumentKind): Entry[] =>
  c.documents
    .filter((d) => d.kind === kind)
    .flatMap((doc) => doc.rows.map((row, i) => ({ doc, row, i })));
export function assessCase(
  record: MonitoredCase,
  peers: MonitoredCase[],
  now: Date,
): Assessment {
  const findings: Finding[] = [];
  const ref = (e: Entry, field: string, owner = record): EvidenceReference => ({
    caseId: owner.id,
    documentId: e.doc.id,
    documentName: e.doc.name,
    row: e.i + 1,
    field,
    value: String(
      field === "issuedAt"
        ? e.doc.issuedAt
        : (e.row[field as keyof EvidenceRow] ?? "缺失"),
    ),
  });
  const add = (
    code: string,
    severity: Finding["severity"],
    title: string,
    detail: string,
    references: EvidenceReference[] = [],
  ) => findings.push({ code, severity, title, detail, references });
  const coverage = (
    [
      "invoice",
      "purchase_order",
      "delivery",
      "payment_history",
    ] as DocumentKind[]
  ).map((kind) => ({
    kind,
    present: record.documents.some((d) => d.kind === kind),
  }));
  if (record.pendingImports?.length)
    add(
      "pending_import",
      "review",
      "新文件尚未完成核对",
      `${record.pendingImports.length} 份原始文件待确认或处理。旧审批暂不可使用。`,
    );
  for (const item of coverage)
    if (!item.present)
      add(
        "missing_" + item.kind,
        "review",
        "材料不完整",
        `缺少${documentLabels[item.kind]}。`,
      );
  for (const doc of record.documents) {
    const age = now.getTime() - Date.parse(doc.issuedAt);
    if (age > 90 * 86400000 || age < 0)
      add(
        "document_date",
        "review",
        "材料日期需要复核",
        age < 0 ? "签发日期在未来。" : "签发日期距今超过 90 天。",
        [ref({ doc, row: doc.rows[0]!, i: 0 }, "issuedAt")],
      );
  }
  const invoices = entries(record, "invoice");
  const seen = new Set<string>();
  const balances: InvoiceBalance[] = [];
  for (const invoice of invoices) {
    const r = invoice.row;
    const identity = key(r.seller) + "|" + key(r.invoiceNumber);
    if (seen.has(identity)) {
      add(
        "duplicate_local",
        "block",
        "案件内重复发票",
        "同一卖方和发票号不能重复计入。",
        [ref(invoice, "invoiceNumber")],
      );
      continue;
    }
    seen.add(identity);
    for (const field of [
      "seller",
      "buyer",
      "currency",
      "amountMinor",
      "dueDate",
    ] as const)
      if (r[field] === undefined)
        add(
          "invoice_missing_" + field,
          "review",
          "发票字段缺失",
          `需要补充${labels[field]}。`,
          [ref(invoice, field)],
        );
    if (r.currency && r.currency !== record.currency)
      add(
        "case_currency",
        "block",
        "融资币种与发票不一致",
        "不进行隐式汇率换算。",
        [ref(invoice, "currency")],
      );
    const matched = (kind: DocumentKind) =>
      entries(record, kind).filter(
        (e) => key(e.row.invoiceNumber) === key(r.invoiceNumber),
      );
    const groups = {
      purchase_order: matched("purchase_order"),
      delivery: matched("delivery"),
      payment_history: matched("payment_history"),
      payment: matched("payment"),
      refund: matched("refund"),
      credit_note: matched("credit_note"),
    };
    for (const kind of [
      "purchase_order",
      "delivery",
      "payment_history",
    ] as const)
      if (!groups[kind].length)
        add(
          "unmatched_" + kind,
          "review",
          "未找到对应凭证",
          `发票 ${r.invoiceNumber} 缺少${documentLabels[kind]}。`,
          [ref(invoice, "invoiceNumber")],
        );
    for (const [kind, list] of Object.entries(groups))
      for (const e of list) {
        for (const field of ["seller", "buyer", "currency"] as const) {
          if (!e.row[field] || !r[field])
            add(
              "missing_" + field,
              "review",
              "交叉核验字段不足",
              `${documentLabels[kind as DocumentKind]}的${labels[field]}缺失。`,
              [ref(invoice, field), ref(e, field)],
            );
          else if (key(e.row[field]) !== key(r[field]))
            add(
              "mismatch_" + field,
              "block",
              "凭证字段冲突",
              `${documentLabels[kind as DocumentKind]}与发票的${labels[field]}不一致。`,
              [ref(invoice, field), ref(e, field)],
            );
        }
      }
    // Allocation amounts must refer to this invoice, not the whole shared order or shipment.
    const unique = (
      kind: Exclude<DocumentKind, "invoice" | "payment_history">,
      list: Entry[],
    ) => {
      const ids = new Set<string>();
      const accepted: Entry[] = [];
      for (const e of list) {
        if (
          !e.row.recordId &&
          (list.length > 1 ||
            ["payment", "refund", "credit_note"].includes(kind))
        ) {
          add(
            "missing_record_id",
            "review",
            "分笔记录缺少唯一编号",
            `${documentLabels[kind]}需填写 recordId，防止重复累加。`,
            [ref(e, "recordId")],
          );
          continue;
        }
        const id = key(e.row.recordId ?? `${e.doc.id}:${e.i}`);
        if (ids.has(id)) {
          add(
            "duplicate_record",
            "block",
            "分笔凭证重复",
            "相同流水或凭证编号只计算一次。",
            [ref(e, "recordId")],
          );
          continue;
        }
        ids.add(id);
        if (e.row.amountMinor === undefined) {
          add(
            "missing_amount",
            "review",
            "分笔金额缺失",
            "无法计算累计金额。",
            [ref(e, "amountMinor")],
          );
          continue;
        }
        accepted.push(e);
      }
      return accepted;
    };
    const orders = unique("purchase_order", groups.purchase_order),
      deliveries = unique("delivery", groups.delivery),
      payments = unique("payment", groups.payment),
      refunds = unique("refund", groups.refund),
      credits = unique("credit_note", groups.credit_note);
    const sum = (list: Entry[]) =>
      list.reduce((n, e) => n + (e.row.amountMinor ?? 0), 0);
    const orderIds = new Set(
      orders.map((e) => key(e.row.orderNumber)).filter(Boolean),
    );
    for (const e of orders)
      if (!e.row.orderNumber)
        add("missing_order", "review", "订单号缺失", "请补充订单关联。", [
          ref(e, "orderNumber"),
        ]);
    if (r.orderNumber && !orderIds.has(key(r.orderNumber)))
      add(
        "mismatch_orderNumber",
        "block",
        "发票订单号无法匹配",
        "发票引用的订单不在已提交订单中。",
        [
          ref(invoice, "orderNumber"),
          ...orders.map((e) => ref(e, "orderNumber")),
        ],
      );
    for (const e of deliveries) {
      if (!e.row.orderNumber || !orderIds.has(key(e.row.orderNumber)))
        add(
          "mismatch_orderNumber",
          "block",
          "交付订单号无法匹配",
          "交付须关联本发票的已提交订单。",
          [ref(e, "orderNumber"), ...orders.map((o) => ref(o, "orderNumber"))],
        );
      if (e.row.accepted !== true)
        add(
          "delivery_not_accepted",
          "block",
          "交付未确认验收",
          "未确认验收的金额不能用于本次融资。",
          [ref(e, "accepted")],
        );
    }
    const invoiced = r.amountMinor ?? 0,
      ordered = sum(orders),
      delivered = sum(deliveries.filter((e) => e.row.accepted === true)),
      credited = sum(credits);
    if (ordered !== invoiced && orders.length)
      add(
        "mismatch_amountMinor",
        "block",
        "订单分配金额与发票不一致",
        "订单各行应填写分配给当前发票的金额；合计需与发票一致。",
        [
          ref(invoice, "amountMinor"),
          ...orders.map((e) => ref(e, "amountMinor")),
        ],
      );
    if (delivered > invoiced)
      add(
        "delivery_overage",
        "block",
        "累计交付超过发票金额",
        "分批交付不会逐笔与整张发票比较，但合计不能超过发票金额。",
        [
          ref(invoice, "amountMinor"),
          ...deliveries.map((e) => ref(e, "amountMinor")),
        ],
      );
    if (credited > invoiced)
      add(
        "credit_overage",
        "block",
        "贷项金额超过发票金额",
        "贷项合计不能超过原始发票。",
        [
          ref(invoice, "amountMinor"),
          ...credits.map((e) => ref(e, "amountMinor")),
        ],
      );
    const history = groups.payment_history;
    if (history.length > 1)
      add(
        "ambiguous_payment_history",
        "review",
        "存在多个余额声明",
        "请保留一份当前有效的付款历史与余额声明。",
        history.map((e) => ref(e, "paidAmountMinor")),
      );
    for (const e of history) {
      if (
        e.row.invoicesPaid === undefined ||
        e.row.latePayments === undefined ||
        e.row.invoicesPaid === 0
      )
        add(
          "payment_unknown",
          "review",
          "付款历史不足",
          "需要有效的已付款笔数和逾期笔数。",
          [ref(e, "invoicesPaid")],
        );
      else if (e.row.latePayments > e.row.invoicesPaid)
        add(
          "payment_invalid",
          "block",
          "付款统计矛盾",
          "逾期笔数超过已付款笔数。",
          [ref(e, "latePayments")],
        );
      else if (e.row.latePayments / e.row.invoicesPaid > 0.1)
        add(
          "late_payments",
          "review",
          "历史逾期比例超过规则阈值",
          "超过 10%，此试用规则未经信用损失校准。",
          [ref(e, "latePayments")],
        );
    }
    const statedPaid =
      history.length === 1 ? history[0]!.row.paidAmountMinor : undefined;
    const paymentKnown = groups.payment.length > 0 || statedPaid !== undefined;
    if (!paymentKnown)
      add(
        "current_payments_unknown",
        "review",
        "当前发票收款情况未知",
        "未提供流水时，须在余额声明填写本发票累计已收款金额；明确未收款请填写 0。",
        [ref(invoice, "invoiceNumber")],
      );
    const paid = groups.payment.length ? sum(payments) : (statedPaid ?? 0),
      refunded = sum(refunds);
    if (
      groups.payment.length &&
      statedPaid !== undefined &&
      paid !== statedPaid
    )
      add(
        "payment_reconciliation",
        "block",
        "收款流水与余额声明不一致",
        "余额声明的累计收款金额应与已提交收款流水合计一致（退款另计）。",
        [
          ...payments.map((e) => ref(e, "amountMinor")),
          ref(history[0]!, "paidAmountMinor"),
        ],
      );
    for (const e of refunds) {
      const original = payments.find(
        (p) => key(p.row.recordId) === key(e.row.relatedRecordId),
      );
      const linkedTotal = sum(
        refunds.filter(
          (f) => key(f.row.relatedRecordId) === key(e.row.relatedRecordId),
        ),
      );
      if (
        !original ||
        !e.row.relatedRecordId ||
        linkedTotal > (original.row.amountMinor ?? 0)
      )
        add(
          "refund_unbacked",
          "block",
          "退款缺少可核对的原收款",
          "退款必须关联原收款编号，关联退款合计不得超过该笔收款。",
          [ref(e, "relatedRecordId"), ref(e, "amountMinor")],
        );
    }
    const netInvoice = Math.max(0, invoiced - credited),
      netPaid = paid - refunded;
    if (netPaid < 0 || netPaid > netInvoice)
      add(
        "payment_overage",
        "block",
        "净收款超出应收范围",
        "请核对收款、退款及贷项金额。",
        [
          ...payments.map((e) => ref(e, "amountMinor")),
          ...refunds.map((e) => ref(e, "amountMinor")),
          ...credits.map((e) => ref(e, "amountMinor")),
        ],
      );
    const outstanding = Math.max(0, netInvoice - netPaid),
      eligible = paymentKnown
        ? Math.max(0, Math.min(netInvoice, delivered) - Math.max(0, netPaid))
        : 0;
    if (
      r.dueDate &&
      Date.parse(r.dueDate) < Date.parse(now.toISOString().slice(0, 10)) &&
      outstanding > 0
    )
      add(
        "overdue",
        "review",
        "未结清发票已经到期",
        "需要补充收款或展期材料。",
        [ref(invoice, "dueDate")],
      );
    balances.push({
      invoiceNumber: r.invoiceNumber,
      invoicedMinor: invoiced,
      orderedMinor: ordered,
      deliveredMinor: delivered,
      creditedMinor: credited,
      paidMinor: paid,
      refundedMinor: refunded,
      outstandingMinor: outstanding,
      eligibleMinor: eligible,
      paymentKnown,
    });
    for (const peer of peers.filter((p) => p.id !== record.id))
      for (const other of entries(peer, "invoice"))
        if (
          r.seller &&
          key(other.row.seller) === key(r.seller) &&
          key(other.row.invoiceNumber) === key(r.invoiceNumber)
        )
          add(
            "duplicate_cross_case",
            "block",
            "跨案件重复发票",
            `本工作区案件「${peer.title}」包含相同卖方和发票号。`,
            [ref(invoice, "invoiceNumber"), ref(other, "invoiceNumber", peer)],
          );
  }
  for (const doc of record.documents.filter((d) => d.kind !== "invoice"))
    doc.rows.forEach((r, i) => {
      if (
        !invoices.some((e) => key(e.row.invoiceNumber) === key(r.invoiceNumber))
      )
        add(
          "orphan_record",
          "review",
          "凭证未关联任何发票",
          "请核对发票号，未关联记录不会计入额度。",
          [ref({ doc, row: r, i }, "invoiceNumber")],
        );
    });
  const eligibleReceivableMinor = balances.reduce(
    (n, b) => n + b.eligibleMinor,
    0,
  );
  const ceiling = Math.floor(eligibleReceivableMinor * 0.8);
  if (invoices.length && record.requestedMinor > ceiling)
    add(
      "advance_limit",
      "review",
      "申请金额超过当前可融资上限",
      `按已验收且未收回的应收金额计算 80% 上限：${(ceiling / 100).toFixed(2)} ${record.currency}。请调整申请或补充凭证。`,
      invoices.map((e) => ref(e, "amountMinor")),
    );
  const outcome = findings.some((f) => f.severity === "block")
    ? "blocked"
    : findings.length
      ? "review"
      : "ready";
  return {
    policyVersion: "invoice-evidence/v2",
    outcome,
    findings,
    balances,
    eligibleReceivableMinor,
    invoiceTotalMinor: balances.reduce((n, b) => n + b.invoicedMinor, 0),
    suggestedCapMinor:
      outcome === "ready" ? Math.min(record.requestedMinor, ceiling) : 0,
    checkedAt: now.toISOString(),
    evidenceDigest: createHash("sha256")
      .update(
        JSON.stringify({
          documents: record.documents
            .map((d) => ({ id: d.id, digest: d.digest }))
            .sort((a, b) => a.id.localeCompare(b.id)),
          pending: [...(record.pendingImports ?? [])].sort(),
          requestedMinor: record.requestedMinor,
          currency: record.currency,
        }),
      )
      .digest("hex"),
    coverage,
  };
}
