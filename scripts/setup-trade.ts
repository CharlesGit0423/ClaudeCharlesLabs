import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { VENV_PYTHON } from '../server/src/tradeguard/worker.ts';

// Prepares Python for TradeGuard inside worker/.venv. Safe to run again after an update.
const run = (cmd: string, args: string[], quiet = false) => spawnSync(cmd, args, { stdio: quiet ? 'pipe' : 'inherit', encoding: 'utf8' });
const fits = (cmd: string, pre: string[]) => run(cmd, [...pre, '-c', 'import sys; sys.exit(0 if sys.version_info >= (3, 11) else 1)'], true).status === 0;
if (!existsSync(VENV_PYTHON)) {
  const found = ([['python3', []], ['python', []], ['py', ['-3']]] as [string, string[]][]).find(([c, pre]) => fits(c, pre));
  if (!found) { console.error('Python 3.11 or later was not found. Install it from https://www.python.org/downloads/ (on Windows, tick "Add python.exe to PATH"), then run this again.'); process.exit(1); }
  if (run(found[0], [...found[1], '-m', 'venv', 'worker/.venv']).status !== 0) { console.error('Could not create the Python environment. On Ubuntu or Debian, run: sudo apt install python3-venv'); process.exit(1); }
}
if (run(VENV_PYTHON, ['-m', 'pip', 'install', '--quiet', '--disable-pip-version-check', '-r', 'worker/requirements.txt']).status !== 0) { console.error('Installing the Python libraries failed. Check the internet connection and run this again.'); process.exit(1); }
console.log('TradeGuard is ready. Start the app; the first download begins by itself and takes several minutes.');
process.exit(0);
