# DCO-DVP — Digital Client Onboarding & Document Verification Platform

A working implementation of the platform described in
`Clause_Project_1__Document_Verification.pdf` (Swiss Regulatory & AI Specification): an
internal RM/Compliance workspace that generates account-specific CDB 20 document
checklists, stores master document templates, ingests client-returned scans/PDFs,
runs a Levenshtein-based redline comparison against the master template so RMs only
need to review clauses that were altered, and logs every action to an immutable audit
ledger.

## Stack

- **`server/`** — Node.js/Express API, SQLite (`better-sqlite3`), local text extraction
  (`pdfjs-dist` for born-digital PDFs, `tesseract.js` for scans/photos).
- **`client/`** — React 19 + Vite + Tailwind CSS v4.

## Running it

```bash
# Terminal 1 — API on :4000
cd server
npm install
npm run dev

# Terminal 2 — UI on :5173 (proxies /api and /uploads to :4000)
cd client
npm install
npm run dev
```

Open http://localhost:5173. The SQLite database and `uploads/` are created on first run
and are gitignored — safe to delete either to reset all demo data.

### OCR for scanned images

The PDF path (born-digital templates and returned PDFs) works out of the box with no
setup. Scanned photos (JPG/PNG/TIFF) go through `tesseract.js`, which needs an English
language model:

- **On-premise mode (spec-compliant):** place the model at
  `server/tessdata/eng.traineddata.gz` (download once from an approved internal mirror,
  or — outside a restricted environment — from
  `https://github.com/naptha/tessdata/raw/gh-pages/4.0.0_best/eng.traineddata.gz`). If
  present, it's used directly and no network call is made at OCR time.
- **Default mode (simpler, needs internet):** if that file isn't present, `tesseract.js`
  automatically downloads the model from its public CDN the first time an image is OCR'd
  and caches it locally after that. This is only a one-time fetch of the (public, static)
  language dictionary — the scanned document itself is never sent anywhere — but it is
  still outbound traffic that the spec's "Swiss Secrecy" requirement (section 6) would
  disallow in a real deployment, where the on-premise mode above should be used instead.

## Walkthrough

1. **Template Repository** (`/templates`) — upload a master PDF for a CDB 20 form
   (Form A/K/T/R/S). The server extracts its clause text and versions it.
2. **New Client** (`/clients/new`) — pick an account type; the mandatory forms and
   required files (section 4.1's table) are generated as a checklist automatically.
3. **Client case** (`/clients/:id`) — upload a client-returned document against a
   checklist item, run OCR extraction, then run the redline comparison. Clauses that
   match the master 100% collapse into a one-line summary; only altered or missing
   clauses are shown for RM review, each with a Levenshtein match %.
4. Dispatch the document for e-signature and simulate the TSP's signing callback.
5. **Audit Log** (`/audit-log`) — every action above (who, what, when, before/after) is
   recorded in an append-only ledger.

## Where this simplifies the full spec

This is a functional demo of the platform's mechanics, not a production banking
system. Notable simplifications, called out in code comments where relevant:

- **No YOLO layout model.** The spec calls for a custom-trained YOLO model to segment
  page regions (handwriting, checkboxes, clauses, signatures) before OCR. Training and
  deploying such a model is out of scope here; instead, clause boundaries are recovered
  directly from the PDF/OCR text's line-position geometry (a standard paragraph-gap
  heuristic), which works well for cleanly formatted legal documents but is a coarser
  signal than true visual layout detection.
- **No OpenCV deskew/perspective correction.** Real scanned photos would need this
  before OCR; `tesseract.js` is called directly on the uploaded image.
- **No real TSP integration.** E-signature dispatch/sign are stubbed state transitions,
  not REST calls to Swisscom/Skribble/Fidentity.
- **No authentication/RBAC.** Every request carries an `x-user-id` header used only for
  audit attribution — there's no login, session, or per-role access control. A real
  deployment needs this in front of both the API and the `/uploads` static file route.
- **SQLite instead of PostgreSQL**, and templates/originals live on local disk instead
  of S3-compatible object storage + a hardened client vault — same relational shape,
  lighter infrastructure for a demo.
- **10-year immutable retention (AMLA Art. 7)** is represented by an append-only table
  with no delete/update path in the API; there's no separate archival/retention job.
