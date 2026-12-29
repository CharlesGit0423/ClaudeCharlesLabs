"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import DataTable, { type ColumnDef } from "@/components/DataTable";
import ExportButtons from "@/components/ExportButtons";
import { SignalBadge } from "@/components/SectorBadge";
import { formatCompactNumber, signClass, signPrefix } from "@/lib/format";

export interface TechnicalRow {
  ticker: string;
  name: string;
  sector: string;
  price: number;
  changePercent: number;
  sma50: number;
  sma200: number;
  rsi14: number;
  aboveSma200: boolean;
  goldenCross: boolean;
  deathCross: boolean;
  volumeSpike: boolean; // latest volume >= 2x 20-day average
  avgVolume20: number;
  latestVolume: number;
}

type SignalKey = "above200" | "below200" | "oversold" | "overbought" | "golden" | "death" | "volumeSpike";

const SIGNAL_DEFS: { key: SignalKey; label: string; test: (r: TechnicalRow) => boolean }[] = [
  { key: "above200", label: "Above 200-day MA", test: (r) => r.aboveSma200 },
  { key: "below200", label: "Below 200-day MA", test: (r) => !r.aboveSma200 },
  { key: "oversold", label: "RSI oversold (<30)", test: (r) => r.rsi14 < 30 },
  { key: "overbought", label: "RSI overbought (>70)", test: (r) => r.rsi14 > 70 },
  { key: "golden", label: "Golden cross (last 10d)", test: (r) => r.goldenCross },
  { key: "death", label: "Death cross (last 10d)", test: (r) => r.deathCross },
  { key: "volumeSpike", label: "Volume spike (2x avg)", test: (r) => r.volumeSpike },
];

export default function TechnicalScanView({ rows }: { rows: TechnicalRow[] }) {
  const [active, setActive] = useState<Set<SignalKey>>(new Set());

  function toggle(key: SignalKey) {
    setActive((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  const filtered = useMemo(() => {
    if (active.size === 0) return rows;
    const tests = SIGNAL_DEFS.filter((d) => active.has(d.key)).map((d) => d.test);
    return rows.filter((r) => tests.every((t) => t(r)));
  }, [rows, active]);

  const columns: ColumnDef<TechnicalRow>[] = [
    { key: "ticker", header: "Ticker", accessor: (r) => r.ticker, render: (r) => <Link href={`/stock/${r.ticker}`} className="font-medium hover:underline">{r.ticker}</Link> },
    { key: "name", header: "Company", accessor: (r) => r.name },
    { key: "price", header: "Price", accessor: (r) => r.price, align: "right", render: (r) => `$${r.price.toFixed(2)}` },
    { key: "changePercent", header: "Chg %", accessor: (r) => r.changePercent, align: "right", render: (r) => <span className={signClass(r.changePercent)}>{signPrefix(r.changePercent)}{r.changePercent.toFixed(2)}%</span> },
    { key: "sma50", header: "50-DMA", accessor: (r) => r.sma50, align: "right", render: (r) => `$${r.sma50.toFixed(2)}` },
    { key: "sma200", header: "200-DMA", accessor: (r) => r.sma200, align: "right", render: (r) => `$${r.sma200.toFixed(2)}` },
    { key: "rsi14", header: "RSI(14)", accessor: (r) => r.rsi14, align: "right", render: (r) => r.rsi14.toFixed(0) },
    { key: "latestVolume", header: "Volume", accessor: (r) => r.latestVolume, align: "right", render: (r) => formatCompactNumber(r.latestVolume) },
    {
      key: "signals",
      header: "Signals",
      accessor: (r) => SIGNAL_DEFS.filter((d) => d.test(r)).length,
      render: (r) => (
        <div className="flex flex-wrap gap-1">
          {r.aboveSma200 ? <SignalBadge tone="good">&gt;200DMA</SignalBadge> : <SignalBadge tone="critical">&lt;200DMA</SignalBadge>}
          {r.rsi14 < 30 && <SignalBadge tone="good">Oversold</SignalBadge>}
          {r.rsi14 > 70 && <SignalBadge tone="warning">Overbought</SignalBadge>}
          {r.goldenCross && <SignalBadge tone="good">Golden X</SignalBadge>}
          {r.deathCross && <SignalBadge tone="critical">Death X</SignalBadge>}
          {r.volumeSpike && <SignalBadge tone="warning">Vol spike</SignalBadge>}
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <div className="card p-4">
        <div className="text-xs text-[var(--text-muted)] mb-2">Signals (combine to narrow the scan — {filtered.length} of {rows.length} match)</div>
        <div className="flex flex-wrap gap-1.5">
          {SIGNAL_DEFS.map((d) => {
            const count = rows.filter(d.test).length;
            return (
              <button
                key={d.key}
                onClick={() => toggle(d.key)}
                className={`rounded-full px-2.5 py-1 text-xs border transition-colors ${
                  active.has(d.key) ? "bg-[var(--series-1)] text-white border-[var(--series-1)]" : "border-[var(--border)] text-[var(--text-secondary)] hover:bg-[var(--surface-2)]"
                }`}
              >
                {d.label} ({count})
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex justify-end">
        <ExportButtons filename="sp500-technical-scan" sheetName="Technical Scan" rows={filtered} />
      </div>

      <DataTable columns={columns} rows={filtered} rowKey={(r) => r.ticker} defaultSortKey="rsi14" maxHeight="65vh" />
    </div>
  );
}
