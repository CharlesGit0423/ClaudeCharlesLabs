"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import DataTable, { type ColumnDef } from "@/components/DataTable";
import ExportButtons from "@/components/ExportButtons";
import SectorBadge from "@/components/SectorBadge";
import { formatCompactUsd, formatDate, signClass, signPrefix } from "@/lib/format";

export interface EarningsRow {
  ticker: string;
  name: string;
  sector: string;
  marketCap: number;
  nextEarningsDate: string;
  daysUntil: number;
  lastEpsSurprisePercent: number;
}

const WINDOWS = [
  { label: "This week", days: 7 },
  { label: "Next 2 weeks", days: 14 },
  { label: "Next 30 days", days: 30 },
  { label: "All upcoming", days: 90 },
] as const;

export default function EarningsView({ rows }: { rows: EarningsRow[] }) {
  const [windowDays, setWindowDays] = useState<number>(30);

  const filtered = useMemo(() => rows.filter((r) => r.daysUntil <= windowDays), [rows, windowDays]);

  const columns: ColumnDef<EarningsRow>[] = [
    { key: "ticker", header: "Ticker", accessor: (r) => r.ticker, render: (r) => <Link href={`/stock/${r.ticker}`} className="font-medium hover:underline">{r.ticker}</Link> },
    { key: "name", header: "Company", accessor: (r) => r.name },
    { key: "sector", header: "Sector", accessor: (r) => r.sector, render: (r) => <SectorBadge sector={r.sector} /> },
    { key: "marketCap", header: "Market Cap", accessor: (r) => r.marketCap, align: "right", render: (r) => formatCompactUsd(r.marketCap) },
    { key: "nextEarningsDate", header: "Report Date", accessor: (r) => r.nextEarningsDate, align: "right", defaultSortDir: "asc", render: (r) => formatDate(r.nextEarningsDate) },
    { key: "daysUntil", header: "Days Out", accessor: (r) => r.daysUntil, align: "right", defaultSortDir: "asc" },
    {
      key: "lastEpsSurprisePercent",
      header: "Last EPS Surprise",
      accessor: (r) => r.lastEpsSurprisePercent,
      align: "right",
      render: (r) => (
        <span className={signClass(r.lastEpsSurprisePercent)}>
          {signPrefix(r.lastEpsSurprisePercent)}
          {r.lastEpsSurprisePercent.toFixed(1)}%
        </span>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex gap-1.5">
          {WINDOWS.map((w) => (
            <button
              key={w.label}
              onClick={() => setWindowDays(w.days)}
              className={`rounded-md px-2.5 py-1 text-xs border transition-colors ${
                windowDays === w.days ? "bg-[var(--series-1)] text-white border-[var(--series-1)]" : "border-[var(--border)] text-[var(--text-secondary)] hover:bg-[var(--surface-2)]"
              }`}
            >
              {w.label} ({rows.filter((r) => r.daysUntil <= w.days).length})
            </button>
          ))}
        </div>
        <ExportButtons filename="sp500-earnings-calendar" sheetName="Earnings" rows={filtered} />
      </div>
      <DataTable columns={columns} rows={filtered} rowKey={(r) => r.ticker} defaultSortKey="nextEarningsDate" maxHeight="70vh" />
    </div>
  );
}
