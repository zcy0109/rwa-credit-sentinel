# File import and invoice balance v2

Implemented locally on 2026-12-02, on top of the first monitoring upgrade.

## Workflow

1. Open a case's **原始材料** tab and choose the material type.
2. Upload PDF (text or scanned), PNG/JPEG, XLSX, or UTF-8 CSV.
3. The API stores original bytes and their SHA-256 hash, marks the case pending, and invalidates
   old approval before extraction begins. Extraction runs in a separate bounded process.
4. Review the original preview/transcript and proposed fields. Every mapped field retains a page/line
   or sheet/cell location, source quote and extraction method. No calibrated confidence score is claimed.
5. Correct or complete fields, select add/replace, inspect all rows and explicitly confirm them.
6. The server attaches provenance (including corrections and reviewer note in import metadata), saves
   evidence and re-evaluates the case. Old approval is never automatically restored.
7. Failed files remain review blockers. Only the reviewer role can dismiss a file with a reason.
   Interrupted extractions become actionable failures after five minutes.

Amounts in the confirmation form and API use integer minor units (cents). Extracted `amount` values
are converted from major units; `amountMinor` or headers ending in `分` are treated as minor units.
Blank values are unknown, not zero. Date formats are conservative ISO YYYY-MM-DD or YYYY/MM/DD.

## Financial rules

For each invoice, order and delivery rows represent allocations **to that invoice**, not the entire
amount of a shared order or shipment. Multiple rows need distinct `recordId` values. Duplicate IDs
are flagged and not added twice. Invoice/order party and currency inconsistencies still block review.

- Allocated orders must sum to the invoice amount.
- Accepted delivery allocations are summed, rather than compared individually with the full invoice.
- Partial delivery reduces eligibility; delivery above the original invoice amount is blocked.
- Credit notes reduce the invoice balance. Positive payment records reduce outstanding amounts.
- Refunds must reference original payment IDs; linked refunds cannot exceed that payment.
- If both a payment ledger and `paidAmountMinor` declaration exist, they must reconcile.
- Without a ledger or explicit paid-amount declaration, current repayment is unknown and requires review.

`netInvoice = invoice - credits`
`netPaid = payments - refunds`
`outstanding = max(0, netInvoice - netPaid)`
`eligible = max(0, min(netInvoice, acceptedDelivery) - max(0, netPaid))`
`policy ceiling = floor(eligible * 0.8)`

Any unresolved finding or pending import prevents approval. The analyst can reduce the requested
amount using the balance panel; a new review is still required. These are prototype accounting and
policy rules, not validated lending policy or legal determinations.

## Storage, API and limits

SQLite's additive `imports` table stores draft metadata and original file bytes. Original documents
can be retrieved through authenticated `/cases/:id/imports/:importId/source`; no public URL is created.
Audit receipts include import metadata and source hashes, not binary file content. Evidence snapshots
retain field provenance and original quoted values. Client-supplied provenance is rejected.

New routes under `/api/monitor`:
- GET /cases/:id/imports
- POST /cases/:id/imports (analyst: version, name, kind, base64)
- GET /cases/:id/imports/:importId/source
- POST /cases/:id/imports/:importId/confirm (analyst: version, strict document, confirmed:true, reason)
- POST /cases/:id/imports/:importId/dismiss (reviewer: version, reason)
- PATCH /cases/:id/request (analyst: version, requestedMinor, reason)

Limits: 4 MB source file, five PDF pages, 12 megapixels per raster page/image, five Excel sheets,
500 input rows/sheet, 40 columns, 100 extracted records, 20 MB declared uncompressed XLSX content,
40 original files/case and 120-second extraction timeout. One extraction runs at a time.
Original binary files are retained; no retention scheduler or malware scanning is claimed.

Local extraction uses PDF.js, ExcelJS, csv-parse, native canvas and Tesseract. OCR needs the English
and Simplified Chinese language assets installed by `npm run setup:ocr`; network is used to download
software/language assets, not to transmit document content. This Mac's OCR assets were populated
from an existing local cache after download failures. They are excluded from Git and source ZIP.

## Validation completed

- `npm run verify`: **54 tests passed** (7 shared, 5 Casper, 42 API), build and retained mock flow passed.
- Ten new tests cover split deliveries, duplicate shipment IDs, payment/credit/refund arithmetic,
  unknown repayments, actual CSV/XLSX/PDF/image parsing, source provenance, permissions, failed imports
  and interrupted-extraction recovery. Existing amount-conflict test now uses a true delivery overage.
- Browser: upload CSV, inspect extracted amount/source cell, replace prior document, confirm all fields,
  reassess, and check 390px mobile horizontal overflow. No page JavaScript errors observed.
- Additional real scanned-PDF test: generated an image-only PDF, rendered it and ran local OCR through
  the API. It returned the correct sample amount and page/OCR-line source references.
- Original Rust contract was not rebuilt (Cargo unavailable), deployed or changed.

All documents used for tests are synthetic. No real underwriting accuracy, unseen-document extraction
accuracy, external reviewer validation, production security audit or live Casper state update is claimed.

## Known boundaries

The mapper handles recognized Chinese/English labels, key-value PDFs and tabular headers. Complex
layouts, handwriting, unusual date/number conventions and arbitrary invoice templates may need manual
completion. XLSX formulas are not evaluated, and cached results are deliberately not imported as facts.
There is no LLM semantic understanding or external authenticity verification. No case settlement/archive
lifecycle, delivery returns, tax recomputation, FX conversion or external invoice subscription was added.
