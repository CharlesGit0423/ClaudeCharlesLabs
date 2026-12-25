import { useState } from 'react';
import { compact, money, monthName } from './api';

const ticks = (max: number) => { const raw = max / 4 || 1, p = 10 ** Math.floor(Math.log10(raw)), s = [1, 2, 2.5, 5, 10].find((m) => m * p >= raw)! * p; return Array.from({ length: Math.ceil(max / s) + 1 }, (_, i) => i * s); };

/** Income and spending by month. Hover or focus a month for exact values; the table holds them all. */
export function TrendChart({ data }: { data: { month: string; income: number; outflow: number }[] }) {
  const [on, setOn] = useState<number | null>(null), [table, setTable] = useState(false);
  const W = 560, H = 220, L = 44, B = 24, T = 10, max = Math.max(1, ...data.flatMap((d) => [d.income, d.outflow])), ts = ticks(max), top = ts.at(-1)!;
  const y = (v: number) => T + (H - T - B) * (1 - Math.max(0, v) / top), band = (W - L) / data.length, bw = Math.min(22, band / 3);
  const bar = (x: number, v: number) => { const h = y(0) - y(v), r = Math.min(4, h); return h <= 0 ? '' : `M${x} ${y(0)}V${y(v) + r}q0-${r} ${r}-${r}h${bw - 2 * r}q${r} 0 ${r} ${r}V${y(0)}z`; };
  return <figure className="viz">
    <figcaption><span className="legend"><i className="s1" />Income</span><span className="legend"><i className="s2" />Spending</span><button className="link" onClick={() => setTable(!table)}>{table ? 'Show chart' : 'Show table'}</button></figcaption>
    {table ? <div className="scroll"><table><thead><tr><th>Month</th><th className="n">Income</th><th className="n">Spending</th></tr></thead><tbody>{data.map((d) => <tr key={d.month}><td>{monthName(d.month, true)}</td><td className="n">{money(d.income)}</td><td className="n">{money(d.outflow)}</td></tr>)}</tbody></table></div>
      : <div className="plot"><svg viewBox={`0 0 ${W} ${H}`} role="group" aria-label="Income and spending, last six months">
        {ts.map((t) => <g key={t}><line x1={L} x2={W} y1={y(t)} y2={y(t)} className="grid" /><text x={L - 8} y={y(t) + 4} textAnchor="end">{top >= 1e4 ? t ? `${+(t / 1e3).toFixed(1)}K` : '0' : t.toLocaleString()}</text></g>)}
        {data.map((d, i) => { const cx = L + band * (i + .5); return <g key={d.month} tabIndex={0} role="img" aria-label={`${monthName(d.month, true)}: income ${money(d.income)}, spending ${money(d.outflow)}`} onPointerEnter={() => setOn(i)} onPointerLeave={() => setOn(null)} onFocus={() => setOn(i)} onBlur={() => setOn(null)}>
          <rect x={L + band * i} y={T} width={band} height={H - T - B} className={on === i ? 'hit on' : 'hit'} /><path d={bar(cx - bw - 1, d.income)} className="f1" /><path d={bar(cx + 1, d.outflow)} className="f2" /><text x={cx} y={H - 6} textAnchor="middle">{monthName(d.month)}</text></g>; })}
      </svg>{on !== null && <div className="tip" style={{ left: `${(L + band * (on + .5)) / W * 100}%` }}><b>{monthName(data[on].month, true)}</b><span><i className="s1" />{money(data[on].income)}</span><span><i className="s2" />{money(data[on].outflow)}</span></div>}</div>}
  </figure>;
}
/** This month by category, against the 3-month average (the tick). */
export function CategoryBars({ data }: { data: { group: string; category: string; now: number; average: number | null; change: number | null }[] }) {
  const max = Math.max(1, ...data.flatMap((d) => [d.now, d.average ?? 0]));
  return <div className="bars"><p className="muted legend-line"><i className="tick" />3-month average</p>{data.map((d) => <div key={d.group + d.category} className="bar" tabIndex={0} title={`${d.category}: ${money(d.now)}${d.average === null ? '' : `, average ${money(d.average)}`}`}>
    <span>{d.category}</span><div><i style={{ width: `${Math.max(0, d.now) / max * 100}%` }} />{d.average !== null && <b style={{ left: `${Math.max(0, d.average) / max * 100}%` }} />}</div><span className="n">{money(d.now, 'SGD', 0)}<small>{d.change === null || Math.abs(d.change) < 1 ? 'as usual' : `${d.change > 0 ? '+' : '−'}${compact(Math.abs(d.change))} vs avg`}</small></span></div>)}</div>;
}
/** Month-end cash, with an optional second line for a what-if. The month list on the page (or the table) holds the exact values. */
export function BalanceChart({ months, after, floor = 0 }: { months: { month: string; closing: number }[]; after?: { month: string; closing: number }[]; floor?: number }) {
  const [on, setOn] = useState<number | null>(null), [table, setTable] = useState(false), W = 560, H = 230, L = 62, R = 12, B = 24, T = 14;
  const all = [...months, ...(after ?? [])].map((m) => m.closing), lo = Math.min(0, ...all), hi = Math.max(1, floor, ...all), step = ticks(hi - lo)[1], a = Math.floor(lo / step) * step, z = Math.ceil(hi / step) * step, ts = Array.from({ length: Math.round((z - a) / step) + 1 }, (_, i) => a + i * step);
  const y = (v: number) => T + (H - T - B) * (1 - (v - a) / (z - a)), band = (W - L - R) / months.length, x = (i: number) => L + band * (i + .5), path = (ms: { closing: number }[]) => ms.map((m, i) => `${i ? 'L' : 'M'}${x(i)} ${y(m.closing)}`).join('');
  const label = (t: number) => Math.abs(t) >= 1e3 ? `${t < 0 ? '−' : ''}${+(Math.abs(t) / 1e3).toFixed(1)}K` : t < 0 ? `−${-t}` : String(t);
  return <figure className="viz">
    <figcaption>{after ? <><span className="legend"><i className="s1" />As planned</span><span className="legend"><i className="s2" />With this</span></> : <span className="legend">Cash at month end</span>}<button type="button" className="link" onClick={() => setTable(!table)}>{table ? 'Show chart' : 'Show table'}</button></figcaption>
    {table ? <div className="scroll"><table><thead><tr><th>Month</th><th className="n">{after ? 'As planned' : 'Cash'}</th>{after && <th className="n">With this</th>}</tr></thead><tbody>{months.map((m, i) => <tr key={m.month}><td>{monthName(m.month, true)}</td><td className="n">{money(m.closing, 'SGD', 0)}</td>{after && <td className="n">{money(after[i].closing, 'SGD', 0)}</td>}</tr>)}</tbody></table></div>
      : <div className="plot"><svg viewBox={`0 0 ${W} ${H}`} role="group" aria-label="Projected cash at the end of each month">
        {ts.map((t) => <g key={t}><line x1={L} x2={W} y1={y(t)} y2={y(t)} className={t === 0 ? 'grid zero' : 'grid'} /><text x={L - 8} y={y(t) + 4} textAnchor="end">{label(t)}</text></g>)}
        {floor > 0 && <g><line x1={L} x2={W} y1={y(floor)} y2={y(floor)} className="floor" /><text x={W} y={y(floor) - 5} textAnchor="end">Your floor</text></g>}
        <path d={path(months)} className="l1" />{after && <path d={path(after)} className="l2" />}
        {months.map((m, i) => <g key={m.month} tabIndex={0} role="img" aria-label={`${monthName(m.month, true)}: ${money(m.closing, 'SGD', 0)}${after ? `, with this ${money(after[i].closing, 'SGD', 0)}` : ''}`} onPointerEnter={() => setOn(i)} onPointerLeave={() => setOn(null)} onFocus={() => setOn(i)} onBlur={() => setOn(null)}>
          <rect x={L + band * i} y={T} width={band} height={H - T - B} className="hit" />{on === i && <line x1={x(i)} x2={x(i)} y1={T} y2={H - B} className="grid" />}<circle cx={x(i)} cy={y(m.closing)} r={on === i ? 5.5 : 4} className="f1 ring" />{after && <circle cx={x(i)} cy={y(after[i].closing)} r={on === i ? 5.5 : 4} className="f2 ring" />}{i % 2 === 0 && <text x={x(i)} y={H - 6} textAnchor="middle">{monthName(m.month)}</text>}</g>)}
      </svg>{on !== null && <div className="tip" style={{ left: `${Math.max(16, Math.min(84, x(on) / W * 100))}%` }}><b>{monthName(months[on].month, true)}</b><span>{after && <i className="s1" />}{money(months[on].closing, 'SGD', 0)}</span>{after && <span><i className="s2" />{money(after[on].closing, 'SGD', 0)}</span>}</div>}</div>}
  </figure>;
}
