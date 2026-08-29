import { Router } from 'express';
import { listAuditLog } from '../services/auditService.js';

const router = Router();

router.get('/', (req, res) => {
  const { entityType, entityId } = req.query;
  res.json(listAuditLog({ entityType, entityId }));
});

export default router;
