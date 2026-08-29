import { Router } from 'express';
import db from '../db/index.js';

const router = Router();

router.get('/', (req, res) => {
  const rows = db.prepare('SELECT * FROM account_types').all();
  res.json(
    rows.map((r) => ({
      id: r.id,
      label: r.label,
      mandatoryForms: JSON.parse(r.mandatory_forms),
      requiredFiles: JSON.parse(r.required_files),
    }))
  );
});

export default router;
