type Row = { txn_date: string; converted_sgd_amount: number; type: string; status: string; is_installment_parent: boolean };
/** Entries under their day, newest first as the server sends them. Drafts stand apart. `cut` means the last day may have more entries than are loaded, so it gets no total. */
export function byDay<T extends Row>(rows: T[], cut: boolean) {
  const drafts = rows.filter((r) => r.status === 'pending_review'), days: { date: string; rows: T[]; spent: number | null }[] = [];
  for (const r of rows) if (r.status !== 'pending_review') { if (days.at(-1)?.date !== r.txn_date) days.push({ date: r.txn_date, rows: [], spent: 0 }); days.at(-1)!.rows.push(r); }
  // As on Home: transfers are not spending, and a purchase split over months counts month by month.
  for (const d of days) d.spent = Math.round(d.rows.reduce((a, r) => a + (r.type === 'expense' && !r.is_installment_parent ? r.converted_sgd_amount : 0), 0) * 100) / 100;
  if (cut && days.length) days.at(-1)!.spent = null;
  return { drafts, days };
}
/** How much a sinking fund should hold by now but does not. Less than one unit counts as on schedule. */
export const behind = (f: { expected: number; saved_amount: number }) => { const n = f.expected - f.saved_amount; return n < 1 ? 0 : n; };
