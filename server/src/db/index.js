import Database from 'better-sqlite3';
import { fileURLToPath } from 'url';
import path from 'path';
import fs from 'fs';
import { ACCOUNT_TYPES } from '../data/checklistRules.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', '..', 'dco-dvp.sqlite3');

export const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf-8');
db.exec(schema);

const seedCount = db.prepare('SELECT COUNT(*) AS n FROM account_types').get().n;
if (seedCount === 0) {
  const insert = db.prepare(
    'INSERT INTO account_types (id, label, mandatory_forms, required_files) VALUES (?, ?, ?, ?)'
  );
  const seedAll = db.transaction((rows) => {
    for (const row of rows) {
      insert.run(row.id, row.label, JSON.stringify(row.mandatoryForms), JSON.stringify(row.requiredFiles));
    }
  });
  seedAll(ACCOUNT_TYPES);
}

export default db;
