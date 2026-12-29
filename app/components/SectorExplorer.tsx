"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import SectorStockBar from "@/components/charts/SectorStockBar";
import { formatCompactUsd, formatPercent, signClass, signPrefix } from "@/lib/format";

export interface SectorSummary {
  sector: string;
  weight: number;
  memberCount: number;
  totalMarketCap: number;
}

export interface StockReturnRow {
  ticker: string;
  name: string;
  sector: string;
  return: number;
}

const PERIODS = ["1M", "3M", "1Y"] as const;
type Period = (typeof PERIODS)[number];

export default function SectorExplorer({
  sectorSummaries,
  returnsByPeriod,
}: {
  sectorSummaries: SectorSummary[];
  returnsByPeriod: Record<Period, StockReturnRow[]>;
}) {
  const [period, setPeriod] = useState<Period>("1M");
  const [sector, setSector] = useState<string>(sectorSummaries[0]?.sector ?? "");

  const rows = returnsByPeriod[period];
  const sectorRows = useMemo(() => rows.filter((r) => r.sector === sector), [rows, sector]);
  const sectorAverage = sectorRows.length ? sectorRows.reduce((s, r) => s + r.return, 0) / sectorRows.length : 0;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-[var(--text-muted)] mr-1">Return period:</span>
        {PERIODS.map((p) => (
          <button
            key={p}
            onClick={() => setPeriod(p)}
            className={`rounded-md px-2.5 py-1 text-xs border transition-colors ${
              period === p ? "bg-[var(--series-1)] text-white border-[var(--series-1)]" : "border-[var(--border)] text-[var(--text-secondary)] hover:bg-[var(--surface-2)]"
            }`}
          >
            {p}
          </button>
        ))}
      </div>

      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {sectorSummaries.map((s) => {
          const avgReturn = rows.filter((r) => r.sector === s.sector).reduce((sum, r, _i, arr) => sum + r.return / arr.length, 0);
          return (
            <button
              key={s.sector}
              onClick={() => setSector(s.sector)}
              className={`text-left card p-3 transition-colors ${sector === s.sector ? "ring-2 ring-[var(--series-1)]" : "hover:bg-[var(--surface-2)]"}`}
            >
              <div className="text-sm font-medium">{s.sector}</div>
              <div className="mt-1 flex items-center justify-between text-xs text-[var(--text-secondary)]">
                <span>{formatPercent(s.weight, 1)} of index</span>
                <span className={signClass(avgReturn)}>
                  {signPrefix(avgReturn)}
                  {formatPercent(avgReturn, 2)}
                </span>
              </div>
              <div className="text-xs text-[var(--text-muted)]">{s.memberCount} members · {formatCompactUsd(s.totalMarketCap)}</div>
            </button>
          );
        })}
      </div>

      <div className="card p-4">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-sm font-medium text-[var(--text-secondary)]">
            {sector} — {period} return vs. sector average ({formatPercent(sectorAverage, 2)})
          </h2>
        </div>
        <SectorStockBar data={sectorRows.map((r) => ({ ticker: r.ticker, return: r.return }))} average={sectorAverage} />
        <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-[var(--text-secondary)]">
          {sectorRows
            .sort((a, b) => b.return - a.return)
            .map((r) => (
              <li key={r.ticker}>
                <Link href={`/stock/${r.ticker}`} className="hover:underline font-medium">
                  {r.ticker}
                </Link>{" "}
                <span className={signClass(r.return - sectorAverage)}>
                  ({r.return - sectorAverage >= 0 ? "+" : ""}
                  {formatPercent(r.return - sectorAverage, 1)} vs sector)
                </span>
              </li>
            ))}
        </ul>
      </div>
    </div>
  );
}
