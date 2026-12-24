import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import * as webpush from 'web-push';

if (existsSync('.env')) { console.log('.env already exists; left unchanged.'); process.exit(0); }
const v = webpush.generateVAPIDKeys();
writeFileSync('.env', readFileSync('.env.example', 'utf8')
  .replace('APP_SECRET=', `APP_SECRET=${randomBytes(32).toString('hex')}`)
  .replace('VAPID_PUBLIC_KEY=', `VAPID_PUBLIC_KEY=${v.publicKey}`)
  .replace('VAPID_PRIVATE_KEY=', `VAPID_PRIVATE_KEY=${v.privateKey}`), { mode: 0o600 });
console.log('Created .env. Check DATABASE_URL, then run: npm run migrate');
