# RWA Sentinel — Evidence Review & Monitoring

A local invoice-finance evidence workspace: read original files, cross-check documents, detect conflicts,
monitor related cases and expiry, invalidate superseded approvals, and preserve review history.

This upgrade extends the original Casper Testnet prototype. The previous demo remains at
`/?view=legacy`; its documentation is [README_LEGACY.md](README_LEGACY.md). The new workflow
records **local review authority only**. It does not settle funds, issue a credit prediction,
verify source authenticity, or publish new on-chain attestations.

## Run

Requires Node **22.13+** (Node 22 tested; built-in `node:sqlite`) and npm.

```sh
npm ci
npm run build
npm run setup:ocr  # one-time English + Simplified Chinese language download
npm run desk
```

Open http://127.0.0.1:5173. The terminal prints separate analyst and reviewer access keys.
Connect as analyst to create cases or upload evidence. Switch to reviewer with the other key
to approve or request changes. Keys remain in page memory, not browser storage.

The server binds to loopback. SQLite records persist at `data/sentinel.sqlite` across restarts;
keys rotate on restart unless supplied through the environment. This is a **single-workspace,
local trial**, not an internet-facing multi-tenant deployment. The token roles are local role
separation, not an identity provider or verified institutional signatures.

## Try the complete lifecycle

1. Connect as analyst; choose **材料一致** to create an explicitly synthetic case.
2. Inspect four documents and their source rows under **原始材料**.
3. Switch to reviewer, reconnect, enter a review reason and approve the current version.
4. Switch back to analyst; under **模拟新证据到达**, reduce delivery amount by 20%.
5. Observe the conflict, two exact source references, invalidated old approval and zero active cap.
6. Submit the corrected amount. The conflict clears, but approval remains invalid until reviewed again.
7. Export the audit receipt; inspect all source snapshots and the hash-linked event history.

The other examples demonstrate immediate amount conflict and cross-case duplicate invoices.
Every new example uses a distinct invoice identifier except the deliberate duplicate pair.

## What is implemented

- Invoice, purchase order, delivery, payment-history/balance declaration, payment, refund and credit-note records.
- PDF text extraction, scanned-PDF/image local OCR, XLSX and UTF-8 CSV imports with human confirmation.
- Per-invoice aggregation of split deliveries and payments; credits and linked refunds affect eligible receivables.
- Exact row/field evidence references; money represented in integer minor units.
- Party, amount, currency, order, acceptance, completeness, ageing and payment-statistic checks.
- Duplicate invoice detection inside and across cases in this workspace only.
- Server-side assessment; clients cannot submit verification flags or approval identities.
- Version-bound human approval, automatic invalidation and zero active authority after changes.
- Immediate reassessment on evidence writes and cross-case changes, plus minute-based expiry scans
  while the service runs. Reads rescan too. There is no external data subscription.
- SQLite transactions, optimistic concurrency, no-op identical evidence updates and durable history.
- Audit receipt with source snapshots, chained event hashes and a receipt hash.
- Chinese responsive workspace, case filtering, JSON upload/template, source inspection and timeline.

## Evidence input

Download the JSON template in the **原始材料** tab. Upload `{ "documents": [...] }` or a document
array. Document IDs identify logical documents: the same ID replaces the current version and
preserves the old version in history. A different ID adds a document. Original PDF, PNG/JPEG, XLSX and CSV files use the separate **上传原始业务文件** flow.
The system stages an unconfirmed draft, preserves original bytes and source positions, and requires
manual field confirmation before calculation. No LLM is used. Unsupported/malformed input is rejected.

Material consistency does not establish commercial truth. Uploaded dates and fields are claims
from the submitted document. Missing data requires review; unresolved conflicts cannot be overridden.
The 80% ceiling now applies to accepted, unpaid eligible receivables after credits and net payments.
The 80% advance ceiling, 90-day age limit and 10% late-payment threshold are transparent prototype
rules, not empirically calibrated lending policy.

## Verification

```sh
npm run verify
```

This builds all workspaces, runs existing and monitoring tests, checks the retained Casper artifacts,
and exercises the original mock API. Monitoring tests cover authenticated API operations,
source conflicts, stale writes, duplicate cases, expiry, restart persistence and approval invalidation.
See [v2 details and validation](docs/FILE_IMPORT_V2.md) and [original upgrade notes](docs/MONITORING_UPGRADE.md) for architecture, API and limitations.

## Origin

Source retrieved through the GitHub connector from `zcy0109/rwa-credit-sentinel`, snapshot
`9ccb04ae48780c2e2beb590311efdad9afcead60`. This local branch is `upgrade/evidence-monitoring`.
No remote push, hosted deployment or new Casper transaction is implied by this checkout.

## File-import limits and migration

English/Chinese labeled fields and tables are mapped conservatively; arbitrary layouts are not
reliably understood. All extracted rows require human confirmation. Unrecognized or ambiguous
fields remain blank. Excel formula caches are not used as financial evidence. Old `.xls` and macro
workbooks are unsupported. Each file is limited to 4 MB, five PDF pages, and 100 extracted records.

New unconfirmed files immediately suspend prior approvals. Failed/interrupted drafts stay pending
until a reviewer excludes them with a reason. Source bytes are retained locally in SQLite.

Policy `invoice-evidence/v2` rechecks existing cases. Older records lacking an explicit invoice-level
paid amount now require review. With no payment ledger, enter `paidAmountMinor: 0` only when the
source explicitly confirms no receipts. Multi-row delivery/order allocations require unique
`recordId` values. Refunds require `relatedRecordId` linking the original payment.
