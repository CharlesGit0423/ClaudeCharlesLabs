-- DCO-DVP data model
-- Mirrors spec section 4.1 (checklist rules), 4.2 (template repo), 4.4/4.5 (OCR + comparison),
-- 4.3 (e-sign dispatch), section 6 (immutable audit log).

CREATE TABLE IF NOT EXISTS account_types (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  mandatory_forms TEXT NOT NULL,      -- JSON array of form codes, e.g. ["FORM_A","FORM_K"]
  required_files TEXT NOT NULL        -- JSON array of required verification file descriptions
);

CREATE TABLE IF NOT EXISTS clients (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  account_type_id TEXT NOT NULL REFERENCES account_types(id),
  relationship_manager TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ONBOARDING', -- ONBOARDING | AWAITING_DOCS | UNDER_REVIEW | APPROVED
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- One row per required form/file generated from the account type's checklist rule.
CREATE TABLE IF NOT EXISTS checklist_items (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES clients(id),
  item_type TEXT NOT NULL,            -- 'FORM' | 'FILE'
  label TEXT NOT NULL,
  form_code TEXT,                     -- set for item_type='FORM'; links to templates.form_code
  status TEXT NOT NULL DEFAULT 'PENDING', -- PENDING | DISPATCHED | RECEIVED | VERIFIED
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Master document templates (F-411 to F-413).
CREATE TABLE IF NOT EXISTS templates (
  id TEXT PRIMARY KEY,
  form_code TEXT NOT NULL,            -- e.g. FORM_A, FORM_K, FORM_T, FORM_R, FORM_S
  name TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  file_path TEXT NOT NULL,
  clauses TEXT NOT NULL,              -- JSON array of clause strings extracted from the master PDF
  uploaded_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Client-returned documents ingested for verification (F-421 to F-434).
CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL REFERENCES clients(id),
  checklist_item_id TEXT REFERENCES checklist_items(id),
  template_id TEXT REFERENCES templates(id),
  original_filename TEXT NOT NULL,
  file_path TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'UPLOADED', -- UPLOADED | OCR_DONE | COMPARED | DISPATCHED | SIGNED
  ocr_text TEXT,
  esign_status TEXT NOT NULL DEFAULT 'NOT_SENT', -- NOT_SENT | SENT | SIGNED
  esign_provider TEXT,
  uploaded_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Redline comparison results (F-441 to F-444).
CREATE TABLE IF NOT EXISTS comparisons (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id),
  template_id TEXT NOT NULL REFERENCES templates(id),
  overall_match_pct REAL NOT NULL,
  clauses TEXT NOT NULL,               -- JSON array of {index, master, uploaded, match_pct, status}
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Immutable audit ledger (section 6). Application layer never updates/deletes rows here.
CREATE TABLE IF NOT EXISTS audit_log (
  id TEXT PRIMARY KEY,
  ts TEXT NOT NULL DEFAULT (datetime('now')),
  user_id TEXT NOT NULL,
  action TEXT NOT NULL,                -- e.g. CREATE_CLIENT, UPLOAD_TEMPLATE, UPLOAD_DOCUMENT, RUN_COMPARISON, DISPATCH_ESIGN, SIGN, OVERRIDE, VIEW, EXPORT
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  before_value TEXT,
  after_value TEXT,
  ip_address TEXT,
  device_metadata TEXT
);
