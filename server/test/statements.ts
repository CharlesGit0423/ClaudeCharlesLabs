import PDFDocument from 'pdfkit';
/** Invented statements that copy how banks lay theirs out. Each row is [x, text]; an x below zero is a right edge. */
type R = [number, string][];
export const pdf = (rows: R[]) => new Promise<Buffer>((res) => {
  const d = new PDFDocument({ margin: 20 }), b: Buffer[] = []; let y = 40;
  d.on('data', (x) => b.push(x)); d.on('end', () => res(Buffer.concat(b))); d.fontSize(8);
  for (const r of rows) { if (y > 740) { d.addPage(); y = 40; } for (const [x, t] of r) d.text(t, x < 0 ? -x - d.widthOfString(t) : x, y, { lineBreak: false }); y += 13; }
  d.end();
});
const n = (v: number) => Math.abs(v).toLocaleString('en', { minimumFractionDigits: 2 });
type Buy = [date: string, text: string, amount: number];
const section = (name: string, no: string, opening: number, buys: Buy[], min: number): R[] => [
  [[40, name], [300, no]], [[40, 'Transaction'], [100, 'Posting'], [480, 'Amount']], [[160, 'BALANCE FROM PREVIOUS STATEMENT'], [-540, n(opening)]],
  ...buys.map(([d, t, a], i): R => [[40, d], [100, d], [160, t], [300, `Transaction Ref 9000000000000000000${1000 + i}`], [-540, n(a) + (a < 0 ? 'CR' : '')]]),
  [[160, 'NEW BALANCE'], [-540, n(opening + buys.reduce((s, b) => s + b[2], 0))]], [[160, 'MINIMUM PAYMENT DUE'], [-540, n(min)]]];
/** One file, a card and a balance transfer. */
export const cardBill = (cut: string, due: string, buys: Buy[], opening = 500) => pdf([[[40, 'ALEX TAN'], [300, 'Statement Date  :'], [420, cut]], [[40, '1 EXAMPLE ROAD'], [300, 'Payment Due Date  :'], [420, due]], [[40, 'Account/Card No.'], [300, 'New Balance']], [[40, '5555-55XX-XXXX-4321']],
  ...section('EVERYDAY CREDIT CARD', '5555-55XX-XXXX-4321', opening, buys, 50), ...section('BALANCE TRANSFER A/C', '9999-1111-2222-8765', 900, [[cut.slice(0, 6), 'INTER BANK PAYMENT - FAST', -300]], 50), [[40, 'Late fee of $ 100.00 every month']]]);
export type Move = [date: string, head: string, more: string[], out: number];
export const bankBook = (asAt: string, opening: number, moves: Move[], o: { columns?: boolean; close?: number; every?: number } = {}) => {
  let bal = opening; const rows: R[] = [[[40, 'Account Summary'], [300, `as at ${asAt}`]], [[40, 'Everyday Savings Account'], [300, 'Account No. 012-3-456789']],
    o.columns === false ? [[40, 'Date'], [110, 'Description']] : [[40, 'Date'], [110, 'Description'], [-380, 'Withdrawal (-)'], [-460, 'Deposit (+)'], [-540, 'Balance']], [[110, 'Balance Brought Forward'], [-540, n(opening)]]];
  moves.forEach(([d, head, more, out], i) => {
    bal = Math.round((bal - out) * 100) / 100; const last = (i + 1) % (o.every ?? 1) === 0 || i === moves.length - 1;
    rows.push([[40, d], [110, head], [out > 0 ? -380 : -460, n(out)], ...(last ? [[-540, n(bal)] as [number, string]] : [])], ...more.map((m): R => [[110, m]]));
    if (i === 2) rows.push([[110, 'Balance Carried Forward'], [-540, n(bal)]], [[40, 'Page 1 of 2']], [[40, 'XX_PRINT_REF_0001']], [[40, 'Everyday Savings Account'], [300, 'Account No. 012-3-456789']], [[110, 'Balance Brought Forward'], [-540, n(bal)]]);
  });
  return pdf([...rows, [[110, 'Total Balance Carried Forward:'], [-540, n(o.close ?? bal)]], [[40, 'A S$50 monthly service fee will be charged below S$200,000.']]]);
};
