# Revision Relay

**A correct order can become stale before it ships.** Revision Relay compares buyer purchase orders with an approved quote, checks whether confirmations refer to that exact order and revision, and gives the next team a receipt it can verify against its own copy of the quote.

[Live demo](https://revision-relay.cottonpastry64.chatgpt.site/) · [Verify a receipt](https://revision-relay.cottonpastry64.chatgpt.site/verify) · [Architecture and walkthrough](https://revision-relay.cottonpastry64.chatgpt.site/architecture)

## Try the $5,000 case

| Step | What the workflow proves |
|---|---|
| Run the review | The quote and PO both total $5,000. The order uses an older revision and changes two quantities. |
| Add the corrected PO | The quantities now match. The buyer’s warehouse condition remains open. |
| Check a revision 3 reply | The wording confirms receiving availability. The reply is rejected because it refers to the wrong revision. |
| Record the revision 4 confirmation | The confirmation matches this order, quote revision, and delivery date. The case is ready for team review. |
| Export a review receipt and add revision 5 | The previous decision becomes historical. A recipient can independently check that the exported receipt covers revision 4, and no longer matches revision 5. |

Try **The buyer’s last line** to see a specific **Awaiting procurement sign-off** result. Try **Recovery drill** to interrupt the real worker and retry the saved input. Under **Import text-based PDFs**, the two synthetic sample files expose page-level findings.

## Run locally

Use Node.js 22.13+ and Python 3. The app runs locally in the browser with no hosted model or API credentials.

```sh
npm ci --omit=optional
npm run prepare:pdf
npm test
npm run evaluate
python3 -m http.server 8080 --directory dist
```

Open http://localhost:8080. The preparation script copies the pinned PDF.js modules and license into the static build. Rebuild the synthetic receipt using `node tests/generate-receipt.mjs > dist/sample-review-receipt.json` after changing project fixtures.

## How it works

```mermaid
flowchart LR
    intake["Text, CSV or PDF"] --> review["Read and reconcile"]
    review --> policy["Decision policy"]
    confirmation["Scoped buyer reply"] --> policy
    policy --> receipt["Versioned review receipt"]
```

- **Structured evidence.** The worker records the exact text line, CSV row, or extracted PDF page and line for each finding. Quantities, units, prices, revisions, currency and delivery are checked independently.
- **Buyer instructions.** A small word and character model complements a Naive Bayes baseline. Ambiguous language abstains. Explicitly scoped confirmation checks run separately from note routing.
- **Versioned review.** IndexedDB stores input versions, events, and outcomes. A new document supersedes the review. The commit guard checks the run token and exact input fingerprints, with one result per run key.
- **Confirmation gate.** Supported procurement and warehouse replies must identify the right quote, purchase order, and revision. Warehouse confirmations must give the quoted date. Negated, provisional, contradictory, and wrong-revision replies stay open.
- **Portable receipt.** The default JSON export omits raw document text. The verifier checks its checksum and compares the supplied quote against the reviewed fingerprint locally. The checksum detects changes to the payload without a corresponding checksum update. It does not establish authorship or authority.

## Evaluation

The versioned synthetic evaluation is in [evaluation.json](evaluation.json). Run `npm run evaluate` to reproduce the comparison. The original order evaluation compares totals-only, the first Revision Relay build, and version-aware routing. The source also includes separate release tests for rejected confirmations, matching PDF evidence, altered receipt payloads, interrupted runs, and stale approvals. Performance metrics describe the recorded local test workload.

## Supported inputs and limits

Pasted text, line-item CSV and selectable-text PDF files up to 2 MB and eight pages. PDF scans, password-protected documents, ambiguous layouts, unsupported units, and nonstandard pricing require manual handling. The review uses a reviewer-selected approved quote and reviewer-asserted confirmation. The browser does not verify procurement identity or release orders. Customer documents stay in browser storage; clear history and raw-evidence exports are explicit controls.

## Third-party component

[Mozilla PDF.js](https://github.com/mozilla/pdf.js), version 5.7.284, Apache-2.0. The prepare script copies the upstream license beside the modules. Everything else in the shipped workflow runs on standard browser APIs. The examples are synthetic and project-specific.
