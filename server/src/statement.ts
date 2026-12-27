import { parseAmount, parseDate, type Line } from './parse.ts';
import { diffDays, round2 } from './util.ts';

/** One printed line of a PDF. `r` is each piece's right edge, which tells withdrawal and deposit columns apart. */
export type Row = { text: string; cells: { s: string; r: number }[] };
export type Section = { name: string | null; last4: string | null; lines: Line[]; opening: number | null; closing: number | null; minPayment: number | null; /** null: the file prints no balances to check against */ checked: boolean | null; gap: number };
export type Statement = { date: string; dated: boolean; due: string | null; sections: Section[] };

const D = String.raw`(?:\d{1,2}[ /-](?:\d{1,2}|[A-Za-z]{3})(?:[ /-](?:20)?\d{2}(?!\d))?)`;
const FULL = String.raw`(?:\d{1,2}[ /-](?:\d{1,2}|[A-Za-z]{3,9})[ /,-]+(?:20)?\d{2}(?!\d))`;
const AMT = String.raw`(?:S\$|RM|\$)?[(-]?\d{1,3}(?:,?\d{3})*\.\d{2}\)?[+-]?(?:\s*(?:CR|DR))?`;
const START = new RegExp(`^(${D})\\s+(?:${D}\\s+)?(\\S.*)$`), TAIL = new RegExp(`^(.*?)(?:^|\\s+)(${AMT})$`, 'i');
const OPENING = /\b(BALANCE FROM PREVIOUS|PREVIOUS (STATEMENT )?BALANCE|LAST (MONTH.?S|STATEMENT) BALANCE|OPENING BALANCE|BEGINNING BALANCE|BALANCE (BROUGHT FORWARD|B\/F))\b/i;
const CLOSING = /\b(NEW BALANCE|CLOSING BALANCE|ENDING BALANCE|BALANCE (CARRIED FORWARD|C\/F)|(SUB-?|GRAND )?TOTAL( BALANCE| AMOUNT DUE| OUTSTANDING)?)\b/i;
const NOT_TXN = /\b(BALANCE (FROM|BROUGHT|CARRIED|B\/F|C\/F)|(NEW|PREVIOUS|OPENING|CLOSING|OUTSTANDING|LEDGER|AVAILABLE) BALANCE|SUB-?TOTAL|TOTAL|MINIMUM PAYMENT|CREDIT LIMIT|PAYMENT DUE|STATEMENT DATE)\b/i;
const CARD_NO = /^([A-Za-z][^\d]*?)\s+((?:[\dX*]{4}[ -]){3}\d{4}|[\dX*]{12}\d{4})(?:\s+[^\d]*)?$/i, ACCT_NO = /^(.*?)\s*\baccount\s*(?:no|number)\.?\s*:?\s*(\d[\d -]{5,}\d)\s*$/i;
const FURNITURE = /^(page\b|date\b|S\/N\b|transaction (details|date)|description\b|account (summary|no))|page\s+\d+\s+of|^\W*$/i;

/** Peels the amounts off the end of a line: "GIRO 9.00 5,478.37" gives the words and both numbers. */
function tail(s: string, max: number) {
  const nums: string[] = []; let m;
  while (nums.length < max && (m = s.match(TAIL))) { nums.unshift(m[2]); s = m[1].trim(); }
  return { text: s, nums };
}
export function statementDates(rows: Row[], today: string) {
  const all = rows.map((r) => r.text), find = (label: RegExp, ok: (d: string) => boolean) => {
    for (let i = 0; i < all.length; i++) {
      const m = all[i].match(label); if (!m) continue;
      // Beside the label, or in the line or two under a table heading.
      for (const t of [all[i].slice(m.index! + m[0].length), all[i + 1] ?? '', all[i + 2] ?? '']) for (const x of t.match(new RegExp(FULL, 'g')) ?? []) { const d = parseDate(x, today); if (d && ok(d)) return d; }
    }
    return null;
  };
  const own = find(/statement\s+date|date\s+of\s+statement/i, (d) => d <= today), any = all.join('\n').match(/\b(\d{1,2} [A-Za-z]{3}[a-z]* 20\d{2})\b/), date = own ?? ((any && parseDate(any[1], today)) || today);
  return { date, dated: !!own, due: own && find(/(payment\s+)?due\s+date|pay(ment)?\s+(due\s+)?by/i, (d) => d > own && diffDays(d, own) <= 45) };
}

/** Banks print the useful part, who was paid, under a generic heading. Put it first and leave out reference and ID numbers. */
export function bankDescription(head: string, more: string[]) {
  const all = [head, ...more].join(' '), how = /PAYNOW/i.test(all) ? 'PayNow' : /\bGIRO\b/i.test(head) ? 'GIRO' : /\bFAST\b/i.test(head) ? 'FAST' : head;
  const keep = more.map((s) => s.replace(/:\s*\d*(\d{4}):/, ' ••$1 ')).filter((s) => !/^(OTHERS?|PAYMENT|TRANSFER|PAYNOW TRANSFER.*|REF\b.*|REF#.*|[\d\s-]+|(?=\S*\d)[A-Z0-9]{8,}|[STFGM]\d{7}[A-Z])$/i.test(s.trim()));
  const who = keep.map((s) => s.match(/^(?:TO|FROM)\s*:\s*(.+)/i)?.[1]).find(Boolean), from = who ? null : more.join(' ').match(/\b\d{8}(DBSS|OCBC|UOVB|SCBL|MBBE|CIBB)SG/i)?.[1].toUpperCase();
  const text = who ?? (keep.join(' ') || (from ? `From ${BIC[from]}` : ''));
  return (text ? `${text} · ${how}` : head).replace(/\s+/g, ' ').slice(0, 300);
}
const BIC: Record<string, string> = { DBSS: 'DBS', OCBC: 'OCBC', UOVB: 'UOB', SCBL: 'Standard Chartered', MBBE: 'Maybank', CIBB: 'CIMB' };

type Raw = { date: string; text: string; more: string[]; amount: number | null; balance: number | null; sign: number; /** in words or by column */ sure: boolean };
type Open = Section & { raw: Raw[]; ends: number[] };
const blank = (name: string | null, last4: string | null): Open => ({ name, last4, lines: [], opening: null, closing: null, minPayment: null, checked: null, gap: 0, raw: [], ends: [] });

export function parseRows(rows: Row[], isCard: boolean, today: string): Statement {
  const dates = statementDates(rows, today), sections: Open[] = []; let cur = blank(null, null), last: Raw | null = null, cols: { out: number; in: number } | null = null; sections.push(cur);
  for (const row of rows) {
    const line = row.text.trim(), id = line.match(isCard ? CARD_NO : ACCT_NO);
    if (id) {
      const last4 = id[2].replace(/\D/g, '').slice(-4), name = id[1].replace(/\b(CARD\s*)?(NO|NUMBER)\.?\s*:?\s*$/i, '').replace(/\s+/g, ' ').trim() || null;
      let s = sections.find((s) => s.last4 === last4); if (!s) sections.push(s = blank(name, last4));
      cur = s; last = null; continue;
    }
    const out = row.cells.find((c) => /withdrawal|debit|money out|paid out/i.test(c.s)), inn = row.cells.find((c) => /deposit|credit|money in|paid in/i.test(c.s));
    if (!isCard && out && inn && out !== inn && /date|balance/i.test(line)) { cols = { out: out.r, in: inn.r }; last = null; continue; }
    const m = line.match(START), date = m && parseDate(m[1], dates.date), t = tail(date ? m![2] : line, isCard ? 1 : 2), num = t.nums.length ? parseAmount(t.nums.at(-1)) : null;
    if (num !== null && OPENING.test(t.text)) { cur.opening ??= num; last = null; continue; } // later pages repeat it
    if (num !== null && /\bMINIMUM PAYMENT\b/i.test(t.text) && !date) { cur.minPayment ??= num; last = null; continue; }
    if (num !== null && CLOSING.test(t.text) && !date) { cur.ends.push(num); if (/NEW BALANCE|CARRIED|CLOSING|C\/F/i.test(t.text)) cur.closing = num; last = null; continue; }
    if (date && !NOT_TXN.test(t.text) && t.text) {
      last = { date, text: t.text, more: [], amount: null, balance: null, sign: 0, sure: false }; fill(last, t.nums, row); cur.raw.push(last); continue;
    }
    if (!last) continue;
    const fx = isCard && line.match(/\b(MYR|USD)\s*([\d,]+\.\d{2})$/i), l = last as Raw & { fx?: [string, number] };
    if (fx) { l.fx ??= [fx[1].toUpperCase(), parseAmount(fx[2])!]; continue; }
    if (FURNITURE.test(line) || NOT_TXN.test(line)) { last = null; continue; }
    if (!isCard && last.amount === null && t.nums.length) { if (t.text) last.more.push(t.text); fill(last, t.nums, row); continue; } // the amount sits on a later line
    if (!isCard && last.more.length < 6) last.more.push(line);
  }
  function fill(r: Raw, nums: string[], row: Row) {
    if (!nums.length) return;
    const a = nums.length > 1 || isCard ? nums.at(-2) ?? nums[0] : nums[0];
    r.amount = parseAmount(a); if (nums.length > 1) r.balance = parseAmount(nums[1].replace(/\+$/, ''));
    if (isCard) { r.sign = 1; r.sure = true; return; } // a CR or minus sign already made it negative
    const word = a.match(/(CR|DR|[+-])$/i)?.[1].toUpperCase(); r.amount = Math.abs(r.amount ?? 0);
    if (word) { r.sign = word === 'DR' || word === '-' ? 1 : -1; r.sure = true; return; }
    const at = cols && row.cells.filter((c) => c.s.endsWith(a)).map((c) => c.r)[0];
    if (at) { r.sign = Math.abs(at - cols!.out) <= Math.abs(at - cols!.in) ? 1 : -1; r.sure = true; }
  }

  for (const s of sections) {
    const raw = s.raw.filter((r) => r.amount);
    if (!isCard) direct(raw, s.opening);
    s.lines = raw.filter((r) => r.sign).map((r) => {
      const ref = r.text.replace(/\s*\bTransaction Ref\s+\d+/i, ''), l: Line = { date: r.date, description: isCard ? ref.replace(/\s+/g, ' ').slice(0, 300) : bankDescription(r.text.replace(/\s+/g, ' '), r.more), amount: round2(r.sign * r.amount!) }, fx = (r as any).fx;
      if (ref !== r.text) l.printed = r.text.replace(/\s+/g, ' ').slice(0, 300);
      if (fx) { l.foreignCurrency = fx[0]; l.foreignAmount = Math.sign(l.amount) * fx[1]; }
      return l;
    });
    // Opening balance plus every line must give the closing balance, so a missed or misread line shows up.
    const start = s.opening ?? (isCard ? null : first(raw)), end = start === null ? null : round2(start + s.lines.reduce((a, l) => a + (isCard ? l.amount : -l.amount), 0)); s.opening = start;
    if (end !== null && s.ends.includes(end)) s.closing = end;
    s.closing ??= isCard ? null : raw.findLast((r) => r.balance !== null)?.balance ?? null;
    if (end !== null && s.closing !== null) { s.gap = round2(s.closing - end); s.checked = s.gap === 0 && raw.length === s.lines.length; }
  }
  const strip = ({ raw: _r, ends: _e, ...s }: Open): Section => s;
  return { ...dates, sections: sections.filter((s) => s.lines.length || (s.last4 && s.closing !== null)).map(strip) };
}
const first = (raw: Raw[]) => raw[0]?.balance !== null && raw[0]?.sign ? round2(raw[0].balance! + raw[0].sign * raw[0].amount!) : null;

/** Works out money in or out from the running balance. The columns are only a fallback. */
function direct(raw: Raw[], opening: number | null) {
  let bal = opening, wait: Raw[] = [];
  for (const r of raw) {
    wait.push(r); if (r.balance === null) continue;
    if (bal !== null && wait.length <= 12) {
      const need = Math.round((bal - r.balance) * 100), amt = wait.map((w) => Math.round(w.amount! * 100)), by = (mask: number) => amt.reduce((a, v, i) => a + (mask >> i & 1 ? -v : v), 0);
      const now = wait.reduce((a, w, i) => a | (w.sign < 0 ? 1 << i : 0), 0), fits = wait.every((w) => w.sign) && by(now) === need ? [now] : Array.from({ length: 1 << wait.length }, (_, k) => k).filter((k) => by(k) === need);
      if (fits.length === 1) wait.forEach((w, i) => { w.sign = fits[0] >> i & 1 ? -1 : 1; });
    }
    bal = r.balance; wait = [];
  }
}
