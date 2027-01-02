import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { config } from '../config.ts';
import { asSystem } from '../db.ts';
import { AppError } from '../util.ts';
import { syncHoldings } from './sync.ts';

/** Decides when the Python worker (worker/) runs, and starts it. It fetches, writes and exits. */
export type Kind = 'asia' | 'us' | 'figures';
const DIR = fileURLToPath(new URL('../../../worker', import.meta.url));
export const VENV_PYTHON = `${DIR}/.venv/${process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'}`;
let program: string[] | null = null, running = false;
/** For tests. */
export const setWorker = (p: string[] | null) => { program = p; };
const command = () => program ?? [VENV_PYTHON, '-m', 'tradeguard'];
export const workerState = (): 'ready' | 'not_installed' | 'running' | 'off' => config.marketData === 'none' ? 'off' : running ? 'running' : existsSync(command()[0]) ? 'ready' : 'not_installed';

// Singapore time, all year. Weekdays are 0 (Sunday) to 6. The US is fetched the morning after, so Tuesday to Saturday.
const TIMES: Record<Kind, { minute: number; days: number[] }> = { asia: { minute: 18 * 60 + 30, days: [1, 2, 3, 4, 5] }, us: { minute: 6 * 60 + 30, days: [2, 3, 4, 5, 6] }, figures: { minute: 20 * 60, days: [1, 2, 3, 4, 5] } };
/** The latest time this should have run, at or before `now`. */
function lastDue(kind: Kind, now: Date) {
  const { minute, days } = TIMES[kind], shift = 8 * 3600e3, midnight = Math.floor((now.getTime() + shift) / 864e5) * 864e5;
  for (let d = midnight; ; d -= 864e5) { const t = d + minute * 60e3 - shift; if (days.includes(new Date(d).getUTCDay()) && t <= now.getTime()) return t; }
}
/** However many runs were missed, each kind is listed once. */
export const dueRuns = (now: Date, last: Record<Kind, Date | null>): Kind[] => (Object.keys(TIMES) as Kind[]).filter((k) => !last[k] || last[k]!.getTime() < lastDue(k, now));

/** A run where more than a tenth of the shares failed is tried again at the next hourly check. */
export const COMPLETE = `(finished_at is not null and error is null and ok > 0 and (select count(*) from jsonb_object_keys(failed)) * 9 <= ok)`;
/** When each kind last worked. */
export const lastRuns = () => asSystem(async (c): Promise<Record<Kind, Date | null>> => {
  const { rows } = await c.query(`select kind, max(started_at) at from tg_runs where ${COMPLETE} group by kind`);
  return { asia: null, us: null, figures: null, ...Object.fromEntries(rows.map((r) => [r.kind, r.at])) };
});

const PASS = ['PATH', 'HOME', 'LANG', 'SYSTEMROOT', 'TEMP', 'TMP', 'USERPROFILE', 'LOCALAPPDATA', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'no_proxy', 'SSL_CERT_FILE', 'REQUESTS_CA_BUNDLE', 'CURL_CA_BUNDLE'];
export async function runWorker(kind: Kind | 'share', symbol?: string): Promise<void> {
  if (running) throw new AppError(409, 'Prices are already being updated. Try again in a few minutes.');
  if (workerState() === 'off') throw new AppError(503, 'Market data is turned off on this computer (MARKET_DATA=none).');
  if (workerState() === 'not_installed') throw new AppError(503, 'TradeGuard needs Python. Run npm run setup:trade on the computer the app runs on.');
  running = true;
  try {
    const [cmd, ...args] = command(), env: Record<string, string> = { DATABASE_URL: config.databaseUrl, PYTHONUTF8: '1' };
    for (const k of PASS) if (process.env[k]) env[k] = process.env[k]!;
    let said = '';
    const code = await new Promise<number | null>((res, rej) => {
      const p = spawn(cmd, program ? args : [...args, '--kind', kind, ...(symbol ? ['--symbol', symbol] : [])], { cwd: DIR, env, timeout: (symbol ? 2 : 45) * 60e3, windowsHide: true });
      for (const s of [p.stdout, p.stderr]) s.on('data', (d) => { said = (said + d).slice(-2000); });
      p.on('error', rej); p.on('close', res);
    });
    if (code === 3) throw new AppError(409, 'Prices are already being updated. Try again in a few minutes.');
    if (code === 4) throw new AppError(422, 'That is not a share on the US, Singapore, Hong Kong or Japan market. Check the Yahoo symbol.');
    if (code !== 0) { console.warn(`TradeGuard ${kind} run failed (${code ?? 'timed out'}): ${said}`); throw new AppError(502, 'Yahoo Finance did not answer properly. The last saved prices are kept.'); }
  } finally {
    // Also after a failed run: some shares may have been saved before it stopped.
    if (kind !== 'figures') await syncHoldings(symbol).catch((e) => console.warn(`TradeGuard: ${(e as Error).message}`));
    running = false;
  }
}

/** Called every hour. Never throws: the rest of the app does not depend on it. */
export async function runDue(now = new Date()) {
  if (workerState() !== 'ready') return;
  await asSystem((c) => c.query(`update tg_runs set finished_at = now(), error = 'The run stopped before it finished.' where finished_at is null and started_at < now() - interval '1 hour'`));
  for (const k of dueRuns(now, await lastRuns())) try { await runWorker(k); } catch (e) { console.warn(`TradeGuard: ${(e as Error).message}`); }
}
