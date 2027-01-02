// `npm run claude`: saves the Claude API key in .env and checks that it works. The key is never shown.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import readline from 'node:readline';
import { parseEnv } from 'node:util';
import Anthropic from '@anthropic-ai/sdk';
import { explain } from '../server/src/llm.ts';

const stop = (m: string): never => { console.log(`\n${m}`); process.exit(1); };
if (!existsSync('.env')) stop(`There is no .env file in this folder.${existsSync('.env.txt') ? ' There is a .env.txt: rename it to .env first.' : ' Open Command Prompt in the app’s folder, or run: npm run setup'}`);
// Notepad can save as UTF-16 or add a mark at the start. Either stops the app from reading the file.
const raw = readFileSync('.env'), text = (raw[0] === 0xff && raw[1] === 0xfe ? raw.toString('utf16le') : raw.toString('utf8')).replace(/^\uFEFF/, ''), nl = text.includes('\r\n') ? '\r\n' : '\n';

const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY }) as any, write = rl._writeToOutput?.bind(rl);
const typed = await new Promise<string>((done) => { rl.once('line', done); rl.once('close', () => done('')); process.stdout.write('Paste your Claude API key and press Enter (nothing shows): '); if (write) rl._writeToOutput = (s: string) => { if (/^[\r\n]+$/.test(s)) write(s); }; });
rl.close();
const key = /sk-ant-[\w-]+/.exec(typed)?.[0] ?? stop('That is not a Claude API key. It starts with sk-ant-. Create one at platform.claude.com. Nothing was changed.');

console.log('\nChecking the key with Claude…');
try {
  await new Anthropic({ apiKey: key, maxRetries: 1, timeout: 60_000 }).messages.create({ model: parseEnv(text).ANTHROPIC_MODEL || (await import('../server/src/config.ts')).config.anthropicModel, max_tokens: 16, messages: [{ role: 'user', content: 'Reply with OK.' }] });
} catch (e) { const { status, message } = e as { status?: number; message: string }; stop(`${status === 401 || status === 403 ? 'Claude did not accept this key. Copy it again, or create a new one at platform.claude.com.' : explain(e)}\nNothing was changed.${status === 400 || status === 404 ? `\nClaude said: ${message.slice(0, 300)}` : ''}`); }

// Every earlier key line goes, because a later empty one would win. So does a key pasted on a line of its own.
const lines = text.split(/\r?\n/), at = lines.findIndex((l) => /^\s*(export\s+)?ANTHROPIC_API_KEY\s*=/.test(l)), rest = lines.map((l, i) => i === at ? `ANTHROPIC_API_KEY=${key}` : l).filter((l, i) => i === at || !/^\s*(#\s*)?(export\s+)?ANTHROPIC_API_KEY\s*=/.test(l) && !/^\s*["']?sk-ant-/.test(l));
if (at < 0) { while (rest.at(-1) === '') rest.pop(); rest.push(`ANTHROPIC_API_KEY=${key}`, ''); }
writeFileSync('.env', rest.join(nl));
console.log('\nThe key works and is saved. Close the app’s window and start it again. The window should then say "Claude is on."');
// A value set in the operating system wins over the .env file, even an empty one.
if (process.env.ANTHROPIC_API_KEY !== undefined && process.env.ANTHROPIC_API_KEY !== key) console.log('\nOne more step: this computer also has its own ANTHROPIC_API_KEY setting, which the app would use instead. Remove it under Windows Settings > "Edit environment variables for your account", then open a new Command Prompt.');
process.exit(0);
