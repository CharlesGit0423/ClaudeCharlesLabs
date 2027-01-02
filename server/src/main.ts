import { buildApp } from './app.ts';
import { config } from './config.ts';
import { runAlerts } from './alerts.ts';
import { asSystem, pool } from './db.ts';
import { fxToSgd, ratesInUse, refreshStockPrices } from './market.ts';
import { migrate } from './migrate.ts';
import { runRecurring } from './recurring.ts';
import { runReminders } from './reminders.ts';
import { runDue } from './tradeguard/worker.ts';

await migrate();
const app = await buildApp();
await app.listen({ port: config.port, host: '0.0.0.0' }).catch((e) => {
  if (e.code !== 'EADDRINUSE') throw e;
  console.error(`\nThe app is already running in another window, or an older copy did not close (port ${config.port} is in use).\nClose the other window, or restart the computer, and start the app again.\n`);
  process.exit(1);
});
console.log(`Family Wealth Copilot is running at ${config.appUrl}`);
console.log(config.anthropicKey ? 'Claude is on.' : 'Claude is off. To turn it on, close this window and run: npm run claude');

// Hourly worker. Every job is idempotent, so restarts and overlaps are harmless.
let busy = false;
async function tick() {
  if (busy) return; busy = true;
  const job = async (name: string, fn: () => Promise<unknown>) => { try { await fn(); } catch (e) { console.error(`${name} failed:`, e); } };
  const today = new Date().toISOString().slice(0, 10);
  await job('FX refresh', async () => { for (const c of await ratesInUse()) await fxToSgd(c, today).catch(() => {}); });
  await job('Stock prices', refreshStockPrices);
  await job('Recurring bills', () => runRecurring());
  await job('Reminders', () => runReminders());
  await job('Alerts', () => runAlerts());
  await job('Session cleanup', () => asSystem((c) => c.query(`delete from sessions where expires_at < now()`)));
  // Not awaited: it can take many minutes, and allows one run at a time.
  if (config.marketData !== 'none') void runDue().catch((e) => console.error('TradeGuard failed:', e));
  busy = false;
}
void tick();
const timer = setInterval(tick, 3600e3);
for (const s of ['SIGINT', 'SIGTERM'] as const) process.once(s, async () => { clearInterval(timer); await app.close(); await pool.end(); process.exit(0); });
