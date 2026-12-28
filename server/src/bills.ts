import type { Ctx, Db } from './db.ts';
import { addDays, addMonths, AppError, daysInMonth, diffDays, monthStart, round2 } from './util.ts';

export type BillDates = { cut_off: string | null; due_date: string | null };
export type Schedule = { statement_day: number; due_day: number; set: Map<string, BillDates> };
export const onDay = (month: string, day: number) => addDays(monthStart(month), Math.min(day, daysInMonth(month)) - 1);

export const cutOff = (s: Schedule, month: string) => s.set.get(month)?.cut_off ?? onDay(month, s.statement_day);
/** The first due day after the cut-off, unless this month has its own date. */
export function dueDate(s: Schedule, month: string) {
  const own = s.set.get(month)?.due_date; if (own) return own;
  const cut = cutOff(s, month), same = onDay(cut, s.due_day);
  return same > cut ? same : onDay(addMonths(monthStart(cut), 1), s.due_day);
}
/** The bill a date falls into: the first one whose cut-off is on or after it. */
export function billFor(s: Schedule, date: string) {
  let m = addMonths(monthStart(date), -2);
  while (cutOff(s, m) < date) m = addMonths(m, 1);
  return m;
}

/** Purchases from the last days before the cut-off that add up exactly to the difference: fewest first, then latest. */
export function likelyLate<T extends { amount: number; date: string }>(items: T[], diff: number): T[] {
  const pool = items.filter((i) => i.amount > 0).sort((a, b) => a.date < b.date ? 1 : -1).slice(0, 15), target = Math.round(diff * 100);
  if (target <= 0) return [];
  let best = 0, size = 99;
  for (let mask = 1; mask < 1 << pool.length; mask++) {
    let sum = 0, n = 0;
    for (let i = 0; i < pool.length; i++) if (mask >> i & 1) { sum += Math.round(pool[i].amount * 100); n++; }
    if (sum === target && n < size) { best = mask; size = n; } // lower masks hold the latest dates
  }
  return pool.filter((_, i) => best >> i & 1);
}

export type BillItem = { id: string; date: string; description: string; amount: number; category: string | null; foreign: { amount: number; currency: string } | null; draft: boolean; confirmed: boolean; carried: boolean; near: boolean };
export type Bill = { month: string; cutOff: string; due: string; usualDates: boolean; entries: number; bankAmount: number | null; /** left of the previous bill, included in the bank's amount */ carried: number; minPayment: number | null; toPay: number; paid: number; remaining: number; status: 'open' | 'due' | 'late' | 'paid' | 'none' | 'rolled'; daysToDue: number; items: BillItem[]; payments: { id: string; date: string; description: string; amount: number }[] };
export type Card = { id: string; name: string; last4: string | null; currency: string; owner_id: string; visibility: string; statement_day: number; due_day: number };
const LATE_WINDOW = 10, HISTORY = 6;

/** Every bill of every card the caller can see, oldest first. Amounts are in the card's currency. */
export async function cardBills(c: Db, x: Ctx, only?: { accountId: string; month: string }): Promise<{ card: Card; schedule: Schedule; open: string; bills: Bill[] }[]> {
  const cards = (await c.query(`select id, name, last4, currency, owner_id, visibility, statement_day, due_day from accounts where kind = 'credit_card' and statement_day is not null and due_day is not null and ($1::uuid is null and not archived or id = $1) order by created_at`, [only?.accountId ?? null])).rows as Card[];
  const out = [];
  for (const card of cards) {
    const saved = (await c.query('select * from card_bills where account_id = $1', [card.id])).rows, schedule: Schedule = { ...card, set: new Map(saved.map((r) => [r.month, r])) };
    const open = billFor(schedule, x.today), oldest = addMonths(open, -HISTORY), first = only && only.month < oldest ? only.month : oldest;
    const rows = (await c.query(
      `select t.*, k.name as category, (case when t.transfer_account_id = $1 and t.received_currency = $2::currency_code then t.received_amount when t.original_currency = $2::currency_code then t.original_amount else t.converted_sgd_amount / fx_on($2::currency_code, t.txn_date) end)::numeric(14,2) as amt
       from transactions t left join categories k on k.id = t.category_id where (t.account_id = $1 or t.transfer_account_id = $1) and not t.is_installment_parent and t.txn_date <= $3 and (t.txn_date > $4 or t.bill_month >= $5) order by t.txn_date desc, t.created_at desc`,
      [card.id, card.currency, x.today, cutOff(schedule, addMonths(first, -1)), first])).rows;
    const items = new Map<string, BillItem[]>(), pays = new Map<string, Bill['payments']>(), put = <T>(m: Map<string, T[]>, k: string, v: T) => { m.set(k, [...(m.get(k) ?? []), v]); };
    for (const t of rows) {
      const natural = billFor(schedule, t.txn_date), amount = Number(t.amt);
      const payment = t.type === 'transfer' && (t.transfer_account_id === card.id ? amount : amount < 0 ? -amount : 0);
      if (payment) { // Money paid after one cut-off and by the next settles the bill that was just cut.
        if (t.status === 'posted') put(pays, t.bill_month ?? addMonths(natural, -1), { id: t.id, date: t.txn_date, description: t.description, amount: payment });
      } else {
        const month = t.bill_month ?? natural, gap = diffDays(cutOff(schedule, month), t.txn_date);
        put(items, month, { id: t.id, date: t.txn_date, description: t.description, amount: t.type === 'income' ? -amount : amount, category: t.category, foreign: t.original_currency === card.currency ? null : { amount: t.original_amount, currency: t.original_currency }, draft: t.status !== 'posted', confirmed: t.bill_confirmed, carried: month > natural, near: gap >= 0 && gap <= 3 && !t.bill_confirmed });
      }
    }
    const bills: Bill[] = [];
    for (let m = first; m <= addMonths(open, 1); m = addMonths(m, 1)) {
      const its = items.get(m) ?? [], ps = pays.get(m) ?? [], row = saved.find((r) => r.month === m), bank = row?.bank_amount ?? null;
      if (!its.length && !ps.length && bank === null && m !== open && m !== only?.month) continue;
      const cut = cutOff(schedule, m), due = dueDate(schedule, m), later = saved.some((r) => r.month > m && r.carried !== null), entries = round2(its.reduce((a, i) => a + (i.draft ? 0 : i.amount), 0)), toPay = Math.max(0, bank ?? entries), paid = round2(ps.reduce((a, p) => a + p.amount, 0)), left = Math.max(0, round2(toPay - paid)), remaining = later ? 0 : left; // a later bank bill already includes anything left
      bills.push({ month: m, cutOff: cut, due, usualDates: !row?.cut_off && !row?.due_date, entries, bankAmount: bank, carried: bank === null ? 0 : row?.carried ?? 0, minPayment: bank === null ? null : row?.min_payment ?? null, toPay, paid, remaining, daysToDue: diffDays(due, x.today), items: its, payments: ps,
        status: cut >= x.today ? 'open' : toPay === 0 ? 'none' : left > 0 && later ? 'rolled' : left === 0 ? 'paid' : due < x.today ? 'late' : 'due' });
    }
    out.push({ card, schedule, open, bills });
  }
  return out;
}

export async function billDetail(c: Db, x: Ctx, accountId: string, month: string) {
  const [r] = await cardBills(c, x, { accountId, month }), bill = r?.bills.find((b) => b.month === month);
  if (!r) throw new AppError(404, 'Set the card’s cut-off and due days first.');
  if (!bill) throw new AppError(404, 'There is no bill for this month yet.');
  const diff = bill.bankAmount === null ? 0 : round2(bill.entries + bill.carried - bill.bankAmount);
  const recent = bill.items.filter((i) => !i.draft && !i.confirmed && i.date > addDays(bill.cutOff, -LATE_WINDOW) && i.date <= bill.cutOff);
  // Too much here: something settled late. Too little: something moved to the next bill was on this one after all.
  const next = r.bills.find((b) => b.month === addMonths(month, 1))?.items.filter((i) => i.carried && !i.draft && !i.confirmed && billFor(r.schedule, i.date) <= month) ?? [];
  return { card: r.card, ...bill, difference: diff, suggest: diff > 0 ? { to: addMonths(month, 1), items: likelyLate(recent, diff) } : { to: month, items: likelyLate(next, -diff) },
    // Once the bank's statement is in, whatever it did not list was not billed.
    unlisted: bill.items.some((i) => i.confirmed) ? bill.items.filter((i) => !i.confirmed && !i.draft).map((i) => i.id) : [] };
}

export async function saveBill(c: Db, x: Ctx, accountId: string, month: string, b: { cut_off?: string | null; due_date?: string | null; bank_amount?: number | null }) {
  const [r] = await cardBills(c, x, { accountId, month }); if (!r) throw new AppError(404, 'Set the card’s cut-off and due days first.');
  const s = r.schedule, old = s.set.get(month), row = { cut_off: b.cut_off === undefined ? old?.cut_off ?? null : b.cut_off, due_date: b.due_date === undefined ? old?.due_date ?? null : b.due_date };
  s.set.set(month, row);
  if (cutOff(s, month) <= cutOff(s, addMonths(month, -1)) || cutOff(s, month) >= cutOff(s, addMonths(month, 1))) throw new AppError(422, 'The cut-off must fall between the previous and next cut-off dates.');
  if (Math.abs(diffDays(cutOff(s, month), onDay(month, s.statement_day))) > 20) throw new AppError(422, 'That cut-off is too far from the card’s usual day.');
  if (dueDate(s, month) <= cutOff(s, month)) throw new AppError(422, 'The due date must be after the cut-off date.');
  await c.query(`insert into card_bills (account_id, month, cut_off, due_date, bank_amount) values ($1,$2,$3,$4,$5) on conflict (account_id, month) do update set cut_off = excluded.cut_off, due_date = excluded.due_date, bank_amount = case when $6 then excluded.bank_amount else card_bills.bank_amount end, updated_at = now()`,
    [accountId, month, row.cut_off, row.due_date, b.bank_amount ?? null, b.bank_amount !== undefined]);
}

export async function moveToBill(c: Db, x: Ctx, accountId: string, ids: string[], month: string) {
  const [r] = await cardBills(c, x, { accountId, month }); if (!r) throw new AppError(404, 'Set the card’s cut-off and due days first.');
  const { rows } = await c.query(`select id, txn_date from transactions where id = any($1) and account_id = $2 and type <> 'transfer' for update`, [ids, accountId]);
  if (rows.length !== new Set(ids).size) throw new AppError(404, 'Some of these entries are not purchases on this card.');
  for (const t of rows) {
    const natural = billFor(r.schedule, t.txn_date);
    if (month < natural) throw new AppError(422, 'A purchase cannot be on a bill that was cut before it was made.');
    if (month > addMonths(natural, 3)) throw new AppError(422, 'That bill is too far after the purchase.');
    await c.query('update transactions set bill_month = $2, bill_confirmed = false where id = $1', [t.id, month === natural ? null : month]);
  }
  return { moved: rows.length };
}

/** The bill a statement printed on this date is for: the month whose usual cut-off is nearest. */
export function billOfStatement(statementDay: number | null, date: string) {
  const m = monthStart(date); if (!statementDay) return m;
  return [m, addMonths(m, 1), addMonths(m, -1)].sort((a, b) => Math.abs(diffDays(onDay(a, statementDay), date)) - Math.abs(diffDays(onDay(b, statementDay), date)))[0];
}

/** Which bill each card purchase in a list falls on, and when that bill is due. */
export async function withBills<T extends { account_id: string | null; txn_date: string; bill_month: string | null; type: string; is_installment_parent: boolean }>(c: Db, rows: T[]) {
  const cards = (await c.query(`select id, statement_day, due_day from accounts where kind = 'credit_card' and statement_day is not null and due_day is not null and id = any($1)`, [[...new Set(rows.map((t) => t.account_id).filter(Boolean))]])).rows;
  if (!cards.length) return rows;
  const saved = (await c.query('select account_id, month, cut_off, due_date from card_bills where account_id = any($1)', [cards.map((k) => k.id)])).rows;
  const by = new Map<string, Schedule>(cards.map((k) => [k.id, { ...k, set: new Map(saved.filter((r) => r.account_id === k.id).map((r) => [r.month, r])) }]));
  return rows.map((t) => { const s = t.type !== 'transfer' && !t.is_installment_parent && by.get(t.account_id!); if (!s) return t; const month = t.bill_month ?? billFor(s, t.txn_date); return { ...t, bill: { month, cutOff: cutOff(s, month), due: dueDate(s, month) } }; });
}
