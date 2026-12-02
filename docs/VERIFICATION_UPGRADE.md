# First-upgrade verification record — 2026-12-02

For the subsequent 54-test file-import release, see [v2 validation](FILE_IMPORT_V2.md).

## Automated validation

Command: `npm run verify`

- Build: shared, Casper adapter, API and React/Vite web application passed.
- Tests: **44 passed** across 10 test files (7 shared, 5 Casper, 32 API).
- Of these, **19 new tests** cover the evidence monitor, persistent case lifecycle and API access.
- Existing mock Casper smoke, contract-source checks, published legacy proof bundle checks and
  full original mock API exercise passed.
- `git diff --check` passed.
- Cargo was not installed. The original Rust contract was not rebuilt, audited or redeployed.

The tests use synthetic fixtures, in-memory/temporary SQLite databases and mock Casper adapters.
No real lender performance, commercial document authenticity or production security is established.

## Browser verification

Used local headless Google Chrome through Playwright after the integrated browser runtime failed
to start on this Mac. Tested against the local Vite and API services.

Passed paths:

1. Analyst connection and synthetic consistent-evidence case.
2. Reviewer role connection and reasoned approval of the current evidence version.
3. Analyst updates delivery amount to 80% of invoice amount.
4. Old approval visibly invalidates and current active cap becomes zero.
5. Exact conflicting delivery row opens with the amount field highlighted.
6. Corrected evidence clears the conflict without automatically restoring approval.
7. Event timeline and downloaded JSON audit receipt.
8. Page reload and reconnection preserve case records.
9. Cross-case duplicate invoice scenario.
10. 390px mobile layout has no document-level horizontal overflow.
11. New-case modal, actual JSON template download and file upload.
12. Invalid JSON shows a useful error; subsequent valid upload succeeds.
13. Reviewer requests additional evidence and the action appears in the timeline.

No page JavaScript exceptions were observed in the main browser journey. Desktop and mobile
screenshots are delivered alongside the repository. This is targeted browser coverage, not a
full cross-browser, accessibility, load, penetration or production deployment test.

## Delivery state

- Local source branch: `upgrade/evidence-monitoring`.
- New primary experience: case evidence review and monitoring; original demo retained separately.
- Local launcher: `../启动RWA工作区.command` (sibling of the repository directory).
- No GitHub push, public deployment, real model call or new on-chain transaction was performed.
- PDF/OCR extraction and external source subscriptions remain unimplemented and are disclosed in UI/docs.
