import { Router } from 'express';
import path from 'path';
import { randomUUID as uuidv4 } from 'crypto';
import db from '../db/index.js';
import { upload } from '../services/uploadConfig.js';
import { extractText, splitIntoClauses } from '../services/ocrService.js';
import { logAction } from '../services/auditService.js';
import { FORM_LABELS } from '../data/checklistRules.js';

const router = Router();

function serializeTemplate(row) {
  return { ...row, clauses: JSON.parse(row.clauses), fileUrl: `/uploads/${path.basename(row.file_path)}` };
}

// F-411 to F-413: master template repository. Uploading a template extracts and
// versions its clause text so the comparison engine has a baseline to redline against.
router.post('/', upload.single('file'), async (req, res) => {
  try {
    const { formCode, name, uploadedBy } = req.body;
    if (!req.file || !formCode || !name || !uploadedBy) {
      return res.status(400).json({ error: 'file, formCode, name and uploadedBy are required' });
    }
    if (!FORM_LABELS[formCode]) {
      return res.status(400).json({ error: `Unknown formCode. Expected one of ${Object.keys(FORM_LABELS).join(', ')}` });
    }

    const text = await extractText(req.file.path, req.file.mimetype);
    const clauses = splitIntoClauses(text);

    const prevVersion = db
      .prepare('SELECT MAX(version) AS v FROM templates WHERE form_code = ?')
      .get(formCode).v;
    const version = (prevVersion || 0) + 1;

    const id = uuidv4();
    db.prepare(
      `INSERT INTO templates (id, form_code, name, version, file_path, clauses, uploaded_by)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(id, formCode, name, version, req.file.path, JSON.stringify(clauses), uploadedBy);

    const template = db.prepare('SELECT * FROM templates WHERE id = ?').get(id);
    logAction({ req, action: 'UPLOAD_TEMPLATE', entityType: 'template', entityId: id, after: template });
    res.status(201).json(serializeTemplate(template));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/', (req, res) => {
  const rows = db.prepare('SELECT * FROM templates ORDER BY form_code, version DESC').all();
  res.json(rows.map(serializeTemplate));
});

router.get('/:id', (req, res) => {
  const row = db.prepare('SELECT * FROM templates WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Not found' });
  res.json(serializeTemplate(row));
});

export default router;
