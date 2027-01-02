import { readdirSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { asSystem, pool } from './db.ts';

const dir = new URL('../migrations/', import.meta.url);
export async function migrate() {
  await asSystem(async (c) => {
    await c.query('select pg_advisory_xact_lock(727001)');
    await c.query('create table if not exists schema_migrations (name text primary key, at timestamptz not null default now())');
    const done = new Set((await c.query('select name from schema_migrations')).rows.map((r) => r.name));
    for (const f of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
      if (done.has(f)) continue;
      await c.query(readFileSync(new URL(f, dir), 'utf8'));
      await c.query('insert into schema_migrations (name) values ($1)', [f]);
      console.log('Applied', f);
    }
    await c.query(readFileSync(new URL('tradeguard/access.sql', import.meta.url), 'utf8'));
  });
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) { await migrate(); await pool.end(); }
