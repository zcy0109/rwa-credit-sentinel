# Monitoring upgrade — original v1 design

Superseded where applicable by [file-import and balance v2](FILE_IMPORT_V2.md). The sections below record the first upgrade; v2 now supports PDF/OCR/XLSX/CSV and split allocations.

## Architecture

`packages/shared/src/monitoring.ts` defines evidence, findings, cases and audit events.
`apps/api/src/services/caseMonitor.ts` computes deterministic assessments and persists transactional
case state plus full event snapshots in SQLite. `monitorRoutes.ts` validates strict JSON schemas and
enforces analyst/reviewer tokens. `MonitorApp.tsx` is the default review workspace.

The original underwriting demo remains isolated as a mock-oriented historical demonstration.
Its browser-controlled verification switches are not used in the new case workflow. The legacy
report/evaluate/anchor HTTP routes refuse real Casper mode. New case approvals do not reach a signer.

## State and trust

A case has an optimistic `version` for all mutations and an `evidenceRevision` for evidence changes.
Approval binds the current evidence revision and digest. Any changed document invalidates active
approval, including changes that still pass all checks. Related duplicates and date expiry trigger
reassessment and invalidation. Correcting evidence never restores an old approval automatically.
The authorization read returns zero unless the latest assessment and approval remain valid.

Analyst and reviewer use separate bearer tokens (at least 16 characters). The reviewer identity is
server-configured, never taken from a review request. Token credentials are intended for local trial;
production requires individual identities, access scope, revocation and secure token transport.
The two roles can read the same local workspace. No cross-tenant access model is claimed.

A single SQLite transaction serializes each write and all its cross-case reassessments, using WAL,
`BEGIN IMMEDIATE` and a busy timeout. Stale writes return HTTP 409. Exact document retries leave
revision and approval unchanged. Changed evidence requires current version; clients must refresh
before retrying after a conflict. Case creation is not an idempotent API.

## API

All routes below are under `/api/monitor` and require `Authorization: Bearer <role-token>`.

| Route | Role / behavior |
| --- | --- |
| GET /session | Either role; identifies server-authorized role |
| GET /cases | Either; reads and rescans cases |
| POST /cases | Analyst; title, requestedMinor, currency, synthetic |
| GET /cases/:id | Either; current record |
| PUT /cases/:id/evidence | Analyst; version, documents |
| POST /cases/:id/review | Reviewer; version, action (approve/request_changes), reason |
| GET /cases/:id/authorization | Either; current local authority, zero if invalid |
| GET /cases/:id/history | Either; complete version snapshots and event hashes |
| GET /cases/:id/receipt | Either; export with receipt hash |
| GET /example | Either; downloadable structured example |
| POST /examples | Analyst; consistent/conflict/duplicate synthetic scenarios |

Configure `SENTINEL_DB_PATH`, `SENTINEL_ANALYST_TOKEN`, `SENTINEL_REVIEW_TOKEN` and optionally
`SENTINEL_REVIEWER_NAME`. `npm run desk` supplies separate random ephemeral role tokens and an
absolute project-local database path. Do not expose this development service to the public internet.

## Audit receipt

Document digests use SHA-256 over canonical JSON (sorted object keys, original array order).
`receivedAt` is server assigned and is excluded from the document content hash. Each event's hash
covers its complete snapshot, actor, reason, time, kind and preceding event hash; the SQLite
sequence number is excluded. Receipt hash covers all receipt fields except `receiptHash` itself.

Hashes support consistency and alteration detection against a previously retained digest. They are
not digital signatures or a trusted timestamp: someone with full database write access could rewrite
an entire chain. New receipts have not been anchored on Casper. The prior published Testnet records
remain evidence of the legacy demo, not of these new cases.

## Deliberate boundaries

- Structured JSON only; no PDF/OCR/LLM extraction or external invoice feeds.
- Exact normalized seller + invoice-number duplicate matching within this workspace. Different
  aliases, missing identity and off-platform financing require additional data and human review.
- A single row per type/invoice is expected. Multiple matching rows trigger review rather than
  silently summing partial deliveries or choosing a convenient record.
- Missing provenance cannot be solved by a content hash. No source authenticity, predictive credit
  accuracy, real lender pilot, production authorization or funds settlement is claimed.
- Monitoring runs while the local service runs; startup/read scans catch accumulated expiry changes.
- Current trial limits: 100 cases, 20 documents/case, 100 rows/document, 1 MB browser upload limit
  and 6 MB JSON API body limit. History retention is not automated. Back up the SQLite database
  using SQLite-aware tooling before deletion or migration.
- Node's built-in SQLite API remains experimental in the tested Node 22 runtime.

## Acceptance

The tests assert meaningful outcomes: exact conflicting source references, denied unprivileged
approval, rejected forged client flags, invalidated prior approvals, no silent reapproval after
correction, cross-case invalidation, automatic expiry, idempotent evidence retry, stale-write rejection,
restart persistence and independent verification of receipt/event hashes.
Browser verification results are recorded separately in `VERIFICATION_UPGRADE.md`.
