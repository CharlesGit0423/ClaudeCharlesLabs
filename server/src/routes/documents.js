import { Router } from 'express';
import path from 'path';
import { randomUUID as uuidv4 } from 'crypto';
import db from '../db/index.js';
import { upload } from '../services/uploadConfig.js';
import { extractText, splitIntoClauses } from '../services/ocrService.js';
import { compareClauses } from '../services/comparisonService.js';
import { logAction } from '../services/auditService.js';

const router = Router();

function serializeDocument(row) {
  return { ...row, fileUrl: `/uploads/${path.basename(row.file_path)}` };
}

// F-431 to F-434: ingest a client-returned document (scan/photo/PDF) against a
// checklist item, tying it to the template it must be verified against.
router.post('/', upload.single('file'), async (req, res) => {
  try {
    const { clientId, checklistItemId, templateId } = req.body;
    if (!req.file || !clientId) {
      return res.status(400).json({ error: 'file and clientId are required' });
    }

    const client = db.prepare('SELECT * FROM clients WHERE id = ?').get(clientId);
    if (!client) return res.status(404).json({ error: 'Unknown clientId' });

    const id = uuidv4();
    db.prepare(
      `INSERT INTO documents (id, client_id, checklist_item_id, template_id, original_filename, file_path, mime_type)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      clientId,
      checklistItemId || null,
      templateId || null,
      req.file.originalname,
      req.file.path,
      req.file.mimetype
    );

    if (checklistItemId) {
      db.prepare("UPDATE checklist_items SET status = 'RECEIVED' WHERE id = ?").run(checklistItemId);
    }

    const document = db.prepare('SELECT * FROM documents WHERE id = ?').get(id);
    logAction({ req, action: 'UPLOAD_DOCUMENT', entityType: 'document', entityId: id, after: document });
    res.status(201).json(serializeDocument(document));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/', (req, res) => {
  const { clientId } = req.query;
  const rows = clientId
    ? db.prepare('SELECT * FROM documents WHERE client_id = ? ORDER BY uploaded_at DESC').all(clientId)
    : db.prepare('SELECT * FROM documents ORDER BY uploaded_at DESC').all();
  res.json(rows.map(serializeDocument));
});

router.get('/:id', (req, res) => {
  const row = db.prepare('SELECT * FROM documents WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Not found' });
  res.json(serializeDocument(row));
});

// F-431 to F-434: run OCR extraction on an already-uploaded document.
router.post('/:id/ocr', async (req, res) => {
  try {
    const doc = db.prepare('SELECT * FROM documents WHERE id = ?').get(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Not found' });

    const text = await extractText(doc.file_path, doc.mime_type);
    db.prepare("UPDATE documents SET ocr_text = ?, status = 'OCR_DONE' WHERE id = ?").run(text, doc.id);

    const after = db.prepare('SELECT * FROM documents WHERE id = ?').get(doc.id);
    logAction({ req, action: 'RUN_OCR', entityType: 'document', entityId: doc.id, before: doc, after });
    res.json(after);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// F-441 to F-444: run the Levenshtein redline comparison against the linked template.
// Requires OCR to have already populated ocr_text.
router.post('/:id/compare', (req, res) => {
  const doc = db.prepare('SELECT * FROM documents WHERE id = ?').get(req.params.id);
  if (!doc) return res.status(404).json({ error: 'Document not found' });
  if (!doc.template_id) return res.status(400).json({ error: 'Document has no linked template_id' });
  if (!doc.ocr_text) return res.status(400).json({ error: 'Run OCR on this document before comparing' });

  const template = db.prepare('SELECT * FROM templates WHERE id = ?').get(doc.template_id);
  if (!template) return res.status(404).json({ error: 'Linked template not found' });

  const masterClauses = JSON.parse(template.clauses);
  const uploadedClauses = splitIntoClauses(doc.ocr_text);
  const { overallMatchPct, clauses } = compareClauses(masterClauses, uploadedClauses);

  const id = uuidv4();
  db.prepare(
    `INSERT INTO comparisons (id, document_id, template_id, overall_match_pct, clauses)
     VALUES (?, ?, ?, ?, ?)`
  ).run(id, doc.id, template.id, overallMatchPct, JSON.stringify(clauses));

  db.prepare("UPDATE documents SET status = 'COMPARED' WHERE id = ?").run(doc.id);

  const comparison = db.prepare('SELECT * FROM comparisons WHERE id = ?').get(id);
  logAction({
    req,
    action: 'RUN_COMPARISON',
    entityType: 'comparison',
    entityId: id,
    after: { documentId: doc.id, templateId: template.id, overallMatchPct },
  });

  res.status(201).json({ ...comparison, clauses: JSON.parse(comparison.clauses) });
});

router.get('/:id/comparisons', (req, res) => {
  const rows = db
    .prepare('SELECT * FROM comparisons WHERE document_id = ? ORDER BY created_at DESC')
    .all(req.params.id);
  res.json(rows.map((r) => ({ ...r, clauses: JSON.parse(r.clauses) })));
});

// F-421 to F-424: dispatch for Qualified Electronic Signature. This is a stubbed
// integration point — a production build would call an accredited Swiss TSP
// (Swisscom, Skribble, Fidentity) via REST; no such external call is made here.
router.post('/:id/esign/dispatch', (req, res) => {
  const { provider } = req.body;
  const before = db.prepare('SELECT * FROM documents WHERE id = ?').get(req.params.id);
  if (!before) return res.status(404).json({ error: 'Not found' });

  db.prepare("UPDATE documents SET esign_status = 'SENT', esign_provider = ?, status = 'DISPATCHED' WHERE id = ?").run(
    provider || 'MOCK_TSP',
    req.params.id
  );
  const after = db.prepare('SELECT * FROM documents WHERE id = ?').get(req.params.id);
  logAction({ req, action: 'DISPATCH_ESIGN', entityType: 'document', entityId: req.params.id, before, after });
  res.json(after);
});

// Simulates the TSP signing callback (F-421 to F-424).
router.post('/:id/esign/sign', (req, res) => {
  const before = db.prepare('SELECT * FROM documents WHERE id = ?').get(req.params.id);
  if (!before) return res.status(404).json({ error: 'Not found' });
  if (before.esign_status !== 'SENT') {
    return res.status(400).json({ error: 'Document must be dispatched for signature first' });
  }

  db.prepare("UPDATE documents SET esign_status = 'SIGNED', status = 'SIGNED' WHERE id = ?").run(req.params.id);
  const after = db.prepare('SELECT * FROM documents WHERE id = ?').get(req.params.id);
  logAction({ req, action: 'SIGN', entityType: 'document', entityId: req.params.id, before, after });
  res.json(after);
});

export default router;
