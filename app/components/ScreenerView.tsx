"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import DataTable, { type ColumnDef } from "@/components/DataTable";
import ExportButtons from "@/components/ExportButtons";
import SectorBadge from "@/components/SectorBadge";
import { formatCompactUsd, formatPercent, signClass, signPrefix } from "@/lib/format";
import { GICS_SECTORS } from "@/lib/data/companies";

export interface ScreenerRow {
  ticker: string;
  name: string;
  sector: string;
  price: number;
  changePercent: number;
  marketCap: number;
  weight: number;
  peRatio: number;
  psRatio: number;
  priceToFcf: number;
  roe: number;
  debtToEquity: number;
  netMargin: number;
  epsTTM: number;
  epsGrowthYoY: number;
  revenueTTM: number;
  freeCashFlowTTM: number;
  dividendYield: number;
  payoutRatio: number;
  isDividendAristocrat: boolean;
  rsi14: number;
  aboveSma200: boolean;
  goldenCross: boolean;
  deathCross: boolean;
  qualityScore: number;
  avgVolume20: number;
}

interface RangeFilterDef {
  key: keyof ScreenerRow;
  label: string;
  step: number;
  toDisplay: (v: number) => number; // transforms stored fraction (e.g. 0.15) into display units (e.g. 15 for %)
  min: number;
  max: number;
}

const RANGE_FILTERS: RangeFilterDef[] = [
  { key: "peRatio", label: "P/E ratio", step: 1, toDisplay: (v) => v, min: 0, max: 60 },
  { key: "psRatio", label: "P/S ratio", step: 0.5, toDisplay: (v) => v, min: 0, max: 20 },
  { key: "priceToFcf", label: "Price / FCF", step: 1, toDisplay: (v) => v, min: 0, max: 50 },
  { key: "roe", label: "ROE %", step: 1, toDisplay: (v) => v * 100, min: 0, max: 50 },
  { key: "debtToEquity", label: "Debt / Equity", step: 0.1, toDisplay: (v) => v, min: 0, max: 4 },
  { key: "netMargin", label: "Net margin %", step: 1, toDisplay: (v) => v * 100, min: -10, max: 50 },
  { key: "dividendYield", label: "Dividend yield %", step: 0.1, toDisplay: (v) => v * 100, min: 0, max: 6 },
  { key: "payoutRatio", label: "Payout ratio %", step: 5, toDisplay: (v) => v * 100, min: 0, max: 100 },
  { key: "rsi14", label: "RSI (14)", step: 1, toDisplay: (v) => v, min: 0, max: 100 },
  { key: "qualityScore", label: "Quality score", step: 1, toDisplay: (v) => v, min: 0, max: 100 },
];

export default function ScreenerView({ rows }: { rows: ScreenerRow[] }) {
  const [ranges, setRanges] = useState<Record<string, [number, number]>>(() =>
    Object.fromEntries(RANGE_FILTERS.map((f) => [f.key, [f.min, f.max]]))
  );
  const [sectors, setSectors] = useState<Set<string>>(new Set(GICS_SECTORS));
  const [aristocratOnly, setAristocratOnly] = useState(false);
  const [above200, setAbove200] = useState(false);
  const [goldenCrossOnly, setGoldenCrossOnly] = useState(false);

  function setRange(key: string, idx: 0 | 1, value: number) {
    setRanges((prev) => {
      const next: [number, number] = [...prev[key]] as [number, number];
      next[idx] = value;
      return { ...prev, [key]: next };
    });
  }

  function toggleSector(sector: string) {
    setSectors((prev) => {
      const next = new Set(prev);
      if (next.has(sector)) next.delete(sector);
      else next.add(sector);
      return next;
    });
  }

  const filtered = useMemo(() => {
    return rows.filter((row) => {
      if (!sectors.has(row.sector)) return false;
      if (aristocratOnly && !row.isDividendAristocrat) return false;
      if (above200 && !row.aboveSma200) return false;
      if (goldenCrossOnly && !row.goldenCross) return false;
      for (const f of RANGE_FILTERS) {
        const [lo, hi] = ranges[f.key];
        const display = f.toDisplay(row[f.key] as number);
        if (display < lo || display > hi) return false;
      }
      return true;
    });
  }, [rows, ranges, sectors, aristocratOnly, above200, goldenCrossOnly]);

  const columns: ColumnDef<ScreenerRow>[] = [
    { key: "ticker", header: "Ticker", accessor: (r) => r.ticker, render: (r) => <Link href={`/stock/${r.ticker}`} className="font-medium hover:underline">{r.ticker}</Link> },
    { key: "sector", header: "Sector", accessor: (r) => r.sector, render: (r) => <SectorBadge sector={r.sector} /> },
    { key: "price", header: "Price", accessor: (r) => r.price, align: "right", render: (r) => `$${r.price.toFixed(2)}` },
    { key: "changePercent", header: "Chg %", accessor: (r) => r.changePercent, align: "right", render: (r) => <span className={signClass(r.changePercent)}>{signPrefix(r.changePercent)}{r.changePercent.toFixed(2)}%</span> },
    { key: "marketCap", header: "Mkt Cap", accessor: (r) => r.marketCap, align: "right", render: (r) => formatCompactUsd(r.marketCap) },
    { key: "peRatio", header: "P/E", accessor: (r) => r.peRatio, align: "right", render: (r) => r.peRatio.toFixed(1) },
    { key: "psRatio", header: "P/S", accessor: (r) => r.psRatio, align: "right", render: (r) => r.psRatio.toFixed(1) },
    { key: "priceToFcf", header: "P/FCF", accessor: (r) => r.priceToFcf, align: "right", render: (r) => r.priceToFcf.toFixed(1) },
    { key: "roe", header: "ROE", accessor: (r) => r.roe, align: "right", render: (r) => formatPercent(r.roe, 1) },
    { key: "debtToEquity", header: "D/E", accessor: (r) => r.debtToEquity, align: "right", render: (r) => r.debtToEquity.toFixed(2) },
    { key: "netMargin", header: "Net Margin", accessor: (r) => r.netMargin, align: "right", render: (r) => formatPercent(r.netMargin, 1) },
    { key: "epsGrowthYoY", header: "EPS Gr. YoY", accessor: (r) => r.epsGrowthYoY, align: "right", render: (r) => <span className={signClass(r.epsGrowthYoY)}>{signPrefix(r.epsGrowthYoY)}{r.epsGrowthYoY.toFixed(1)}%</span> },
    { key: "dividendYield", header: "Div Yield", accessor: (r) => r.dividendYield, align: "right", render: (r) => formatPercent(r.dividendYield, 2) },
    { key: "payoutRatio", header: "Payout", accessor: (r) => r.payoutRatio, align: "right", render: (r) => (r.payoutRatio ? formatPercent(r.payoutRatio, 0) : "—") },
    { key: "isDividendAristocrat", header: "Aristocrat", accessor: (r) => (r.isDividendAristocrat ? 1 : 0), align: "right", render: (r) => (r.isDividendAristocrat ? "★" : "—") },
    { key: "rsi14", header: "RSI(14)", accessor: (r) => r.rsi14, align: "right", render: (r) => r.rsi14.toFixed(0) },
    { key: "aboveSma200", header: ">200DMA", accessor: (r) => (r.aboveSma200 ? 1 : 0), align: "right", render: (r) => (r.aboveSma200 ? "✓" : "—") },
    { key: "goldenCross", header: "Golden X", accessor: (r) => (r.goldenCross ? 1 : 0), align: "right", render: (r) => (r.goldenCross ? "✓" : "—") },
    { key: "qualityScore", header: "Quality", accessor: (r) => r.qualityScore, align: "right", render: (r) => r.qualityScore },
  ];

  return (
    <div className="space-y-4">
      <details className="card p-4" open>
        <summary className="cursor-pointer text-sm font-medium text-[var(--text-secondary)]">Filters ({filtered.length} of {rows.length} match)</summary>
        <div className="mt-4 grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {RANGE_FILTERS.map((f) => (
            <div key={f.key}>
              <label className="text-xs text-[var(--text-muted)] flex justify-between">
                <span>{f.label}</span>
                <span className="tabular">
                  {ranges[f.key][0]} – {ranges[f.key][1]}
                </span>
              </label>
              <div className="flex gap-2 mt-1">
                <input
                  type="number"
                  step={f.step}
                  value={ranges[f.key][0]}
                  onChange={(e) => setRange(f.key, 0, Number(e.target.value))}
                  className="w-full rounded-md border border-[var(--border)] bg-[var(--surface-1)] px-2 py-1 text-xs tabular"
                />
                <input
                  type="number"
                  step={f.step}
                  value={ranges[f.key][1]}
                  onChange={(e) => setRange(f.key, 1, Number(e.target.value))}
                  className="w-full rounded-md border border-[var(--border)] bg-[var(--surface-1)] px-2 py-1 text-xs tabular"
                />
              </div>
            </div>
          ))}
        </div>

        <div className="mt-4 flex flex-wrap gap-4 items-start">
          <div>
            <div className="text-xs text-[var(--text-muted)] mb-1">Sectors</div>
            <div className="flex flex-wrap gap-1.5 max-w-md">
              {GICS_SECTORS.map((s) => (
                <button
                  key={s}
                  onClick={() => toggleSector(s)}
                  className={`rounded-full px-2 py-0.5 text-xs border transition-colors ${
                    sectors.has(s) ? "bg-[var(--series-1)]/10 border-[var(--series-1)] text-[var(--series-1)]" : "border-[var(--border)] text-[var(--text-muted)]"
                  }`}
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
          <div className="flex flex-col gap-1.5">
            <label className="flex items-center gap-2 text-xs">
              <input type="checkbox" checked={aristocratOnly} onChange={(e) => setAristocratOnly(e.target.checked)} />
              Dividend Aristocrats only
            </label>
            <label className="flex items-center gap-2 text-xs">
              <input type="checkbox" checked={above200} onChange={(e) => setAbove200(e.target.checked)} />
              Trading above 200-day MA
            </label>
            <label className="flex items-center gap-2 text-xs">
              <input type="checkbox" checked={goldenCrossOnly} onChange={(e) => setGoldenCrossOnly(e.target.checked)} />
              Recent golden cross only
            </label>
          </div>
        </div>
      </details>

      <div className="flex justify-end">
        <ExportButtons filename="sp500-screener" sheetName="Screener" rows={filtered} />
      </div>

      <DataTable columns={columns} rows={filtered} rowKey={(r) => r.ticker} defaultSortKey="marketCap" maxHeight="65vh" />
    </div>
  );
}
