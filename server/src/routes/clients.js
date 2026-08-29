import { Router } from 'express';
import { randomUUID as uuidv4 } from 'crypto';
import db from '../db/index.js';
import { logAction } from '../services/auditService.js';
import { FORM_LABELS } from '../data/checklistRules.js';

const router = Router();

function serializeClient(client) {
  const items = db
    .prepare('SELECT * FROM checklist_items WHERE client_id = ? ORDER BY created_at')
    .all(client.id);
  return { ...client, checklist: items };
}

// F-401 to F-403: creating a client auto-generates its document checklist from the
// account type's mandatory forms + required files.
router.post('/', (req, res) => {
  const { name, accountTypeId, relationshipManager } = req.body;
  if (!name || !accountTypeId || !relationshipManager) {
    return res.status(400).json({ error: 'name, accountTypeId and relationshipManager are required' });
  }

  const accountType = db.prepare('SELECT * FROM account_types WHERE id = ?').get(accountTypeId);
  if (!accountType) return res.status(404).json({ error: 'Unknown accountTypeId' });

  const clientId = uuidv4();
  const insertClient = db.prepare(
    'INSERT INTO clients (id, name, account_type_id, relationship_manager) VALUES (?, ?, ?, ?)'
  );
  const insertItem = db.prepare(
    'INSERT INTO checklist_items (id, client_id, item_type, label, form_code) VALUES (?, ?, ?, ?, ?)'
  );

  const create = db.transaction(() => {
    insertClient.run(clientId, name, accountTypeId, relationshipManager);
    for (const formCode of JSON.parse(accountType.mandatory_forms)) {
      insertItem.run(uuidv4(), clientId, 'FORM', FORM_LABELS[formCode] || formCode, formCode);
    }
    for (const file of JSON.parse(accountType.required_files)) {
      insertItem.run(uuidv4(), clientId, 'FILE', file, null);
    }
  });
  create();

  const client = db.prepare('SELECT * FROM clients WHERE id = ?').get(clientId);
  logAction({ req, action: 'CREATE_CLIENT', entityType: 'client', entityId: clientId, after: client });
  res.status(201).json(serializeClient(client));
});

router.get('/', (req, res) => {
  const rows = db.prepare('SELECT * FROM clients ORDER BY created_at DESC').all();
  res.json(rows.map(serializeClient));
});

router.get('/:id', (req, res) => {
  const client = db.prepare('SELECT * FROM clients WHERE id = ?').get(req.params.id);
  if (!client) return res.status(404).json({ error: 'Not found' });
  logAction({ req, action: 'VIEW', entityType: 'client', entityId: client.id });
  res.json(serializeClient(client));
});

// RMs can customize the auto-generated checklist (spec: "RMs can customize checklists as needed").
router.patch('/:clientId/checklist/:itemId', (req, res) => {
  const { status } = req.body;
  const valid = ['PENDING', 'DISPATCHED', 'RECEIVED', 'VERIFIED'];
  if (!valid.includes(status)) return res.status(400).json({ error: `status must be one of ${valid.join(', ')}` });

  const before = db.prepare('SELECT * FROM checklist_items WHERE id = ? AND client_id = ?').get(
    req.params.itemId,
    req.params.clientId
  );
  if (!before) return res.status(404).json({ error: 'Not found' });

  db.prepare('UPDATE checklist_items SET status = ? WHERE id = ?').run(status, req.params.itemId);
  const after = db.prepare('SELECT * FROM checklist_items WHERE id = ?').get(req.params.itemId);
  logAction({
    req,
    action: 'OVERRIDE',
    entityType: 'checklist_item',
    entityId: req.params.itemId,
    before,
    after,
  });
  res.json(after);
});

export default router;
