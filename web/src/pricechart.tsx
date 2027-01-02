import { CandlestickSeries, createChart, createSeriesMarkers, LineSeries, type IChartApi } from 'lightweight-charts';
import { useEffect, useRef, useState } from 'react';
import { nice } from './api';

type Bar = { date: string; open: number; high: number; low: number; close: number; volume: number; ema21: number | null; sma50: number | null; sma200: number | null };
const LINES = [['ema21', 'EMA 21', '--s1'], ['sma50', 'SMA 50', '--s2'], ['sma200', 'SMA 200', '--s3']] as const;
/** Daily prices with three averages. Rising days are hollow and falling days are filled, so colour is not needed to read them. */
export default function PriceChart({ data, name, format, marks }: { data: Bar[]; name: string; format: (n: number | null) => string; /** Trades, shown as arrows. */ marks?: { date: string; side: 'bought' | 'sold' }[] }) {
  const box = useRef<HTMLDivElement>(null), [table, setTable] = useState(false), [at, setAt] = useState<Bar | null>(null), [dark, setDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches);
  useEffect(() => { const m = matchMedia('(prefers-color-scheme: dark)'), f = () => setDark(m.matches); m.addEventListener('change', f); return () => m.removeEventListener('change', f); }, []);
  useEffect(() => {
    if (!box.current) return;
    const css = getComputedStyle(document.documentElement), c = (v: string) => css.getPropertyValue(v).trim(), by = new Map(data.map((b) => [b.date, b])), ink = c('--ink2');
    const chart: IChartApi = createChart(box.current, { autoSize: true, layout: { background: { color: 'transparent' }, textColor: ink, fontFamily: 'system-ui, sans-serif' }, grid: { vertLines: { visible: false }, horzLines: { color: c('--line') } }, rightPriceScale: { borderVisible: false }, timeScale: { borderColor: c('--line') }, localization: { priceFormatter: (n: number) => n >= 1000 ? n.toFixed(0) : n.toFixed(2) }, handleScroll: { vertTouchDrag: false }, handleScale: { mouseWheel: false } });
    const candles = chart.addSeries(CandlestickSeries, { upColor: c('--surface'), downColor: ink, borderUpColor: ink, borderDownColor: ink, wickUpColor: ink, wickDownColor: ink, priceLineVisible: false }); candles.setData(data.map((b) => ({ time: b.date, open: b.open, high: b.high, low: b.low, close: b.close })));
    if (marks?.length) createSeriesMarkers(candles, marks.filter((m) => m.date >= data[0].date).map((m) => ({ time: data.findLast((b) => b.date <= m.date)!.date, position: m.side === 'bought' ? 'belowBar' as const : 'aboveBar' as const, shape: m.side === 'bought' ? 'arrowUp' as const : 'arrowDown' as const, color: c('--accent'), text: m.side === 'bought' ? 'Bought' : 'Sold' })).sort((a, b) => a.time < b.time ? -1 : 1));
    for (const [k, , v] of LINES) chart.addSeries(LineSeries, { color: c(v), lineWidth: 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerRadius: 4 }).setData(data.filter((b) => b[k] !== null).map((b) => ({ time: b.date, value: b[k]! })));
    chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, data.length - Math.round(box.current.clientWidth / 6)), to: data.length + 1 });
    chart.subscribeCrosshairMove((e) => setAt(e.time ? by.get(e.time as string) ?? null : null));
    return () => chart.remove();
  }, [data, table, dark, JSON.stringify(marks)]);
  const b = at ?? data.at(-1)!;
  return <figure className="viz prices"><figcaption>{LINES.map(([k, l, v]) => <span className="legend" key={k}><i style={{ background: `var(${v})` }} />{l} {format(b[k])}</span>)}<button type="button" className="link" onClick={() => setTable(!table)}>{table ? 'Show chart' : 'Show table'}</button></figcaption>
    <p className="muted"><small>{nice(b.date, true)}: open {format(b.open)}, high {format(b.high)}, low {format(b.low)}, close {format(b.close)}. Hollow days closed higher than they opened.</small></p>
    {table ? <div className="scroll tall"><table><thead><tr><th>Date</th><th className="n">Open</th><th className="n">High</th><th className="n">Low</th><th className="n">Close</th><th className="n">EMA 21</th><th className="n">SMA 50</th><th className="n">SMA 200</th></tr></thead><tbody>{[...data].reverse().map((r) => <tr key={r.date}><td>{nice(r.date, true)}</td>{[r.open, r.high, r.low, r.close, r.ema21, r.sma50, r.sma200].map((n, i) => <td className="n" key={i}>{format(n)}</td>)}</tr>)}</tbody></table></div>
      : <div ref={box} className="canvas" role="img" aria-label={`${name}: daily prices from ${nice(data[0].date, true)} to ${nice(data.at(-1)!.date, true)}. Last close ${format(data.at(-1)!.close)}. Use Show table for every figure.`} />}</figure>;
}
