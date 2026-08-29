import { randomUUID as uuidv4 } from 'crypto';
import db from '../db/index.js';

const insertStmt = db.prepare(`
  INSERT INTO audit_log (id, user_id, action, entity_type, entity_id, before_value, after_value, ip_address, device_metadata)
  VALUES (@id, @userId, @action, @entityType, @entityId, @beforeValue, @afterValue, @ipAddress, @deviceMetadata)
`);

// Section 6: every RM/Compliance action is logged with actor, action, before/after state.
// This is an append-only ledger — no update/delete path is exposed anywhere in the API.
export function logAction({ req, action, entityType, entityId, before = null, after = null }) {
  insertStmt.run({
    id: uuidv4(),
    userId: req?.headers['x-user-id'] || 'anonymous-rm',
    action,
    entityType,
    entityId,
    beforeValue: before ? JSON.stringify(before) : null,
    afterValue: after ? JSON.stringify(after) : null,
    ipAddress: req?.ip || null,
    deviceMetadata: req?.headers['user-agent'] || null,
  });
}

export function listAuditLog({ entityType, entityId } = {}) {
  if (entityType && entityId) {
    return db
      .prepare('SELECT * FROM audit_log WHERE entity_type = ? AND entity_id = ? ORDER BY ts DESC')
      .all(entityType, entityId);
  }
  return db.prepare('SELECT * FROM audit_log ORDER BY ts DESC LIMIT 500').all();
}
