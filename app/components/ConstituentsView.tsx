"use client";

import { useState } from "react";
import Link from "next/link";
import DataTable, { type ColumnDef } from "@/components/DataTable";
import ExportButtons from "@/components/ExportButtons";
import SectorBadge from "@/components/SectorBadge";
import { formatCompactUsd, formatDate, formatPercent, signClass, signPrefix } from "@/lib/format";

export interface ConstituentRow {
  ticker: string;
  name: string;
  sector: string;
  price: number;
  changePercent: number;
  marketCap: number;
  weight: number;
  additionDate: string;
}

export interface CandidateRow {
  ticker: string;
  name: string;
  sector: string;
  marketCap: number;
  epsTTM: number;
  earningsConsistency: number;
}

export default function ConstituentsView({
  constituents,
  candidates,
  recentAdditions,
}: {
  constituents: ConstituentRow[];
  candidates: CandidateRow[];
  recentAdditions: ConstituentRow[];
}) {
  const [tab, setTab] = useState<"active" | "watchlist">("active");

  const constituentColumns: ColumnDef<ConstituentRow>[] = [
    { key: "ticker", header: "Ticker", accessor: (r) => r.ticker, render: (r) => <Link href={`/stock/${r.ticker}`} className="font-medium hover:underline">{r.ticker}</Link> },
    { key: "name", header: "Company", accessor: (r) => r.name },
    { key: "sector", header: "GICS Sector", accessor: (r) => r.sector, render: (r) => <SectorBadge sector={r.sector} /> },
    { key: "price", header: "Price", accessor: (r) => r.price, align: "right", render: (r) => `$${r.price.toFixed(2)}` },
    {
      key: "changePercent",
      header: "Chg %",
      accessor: (r) => r.changePercent,
      align: "right",
      render: (r) => (
        <span className={signClass(r.changePercent)}>
          {signPrefix(r.changePercent)}
          {r.changePercent.toFixed(2)}%
        </span>
      ),
    },
    { key: "marketCap", header: "Market Cap", accessor: (r) => r.marketCap, align: "right", render: (r) => formatCompactUsd(r.marketCap) },
    { key: "weight", header: "Index Weight", accessor: (r) => r.weight, align: "right", render: (r) => formatPercent(r.weight, 2) },
    { key: "additionDate", header: "Added", accessor: (r) => r.additionDate, align: "right", render: (r) => formatDate(r.additionDate) },
  ];

  const candidateColumns: ColumnDef<CandidateRow>[] = [
    { key: "ticker", header: "Ticker", accessor: (r) => r.ticker, render: (r) => <span className="font-medium">{r.ticker}</span> },
    { key: "name", header: "Company", accessor: (r) => r.name },
    { key: "sector", header: "GICS Sector", accessor: (r) => r.sector, render: (r) => <SectorBadge sector={r.sector} /> },
    { key: "marketCap", header: "Market Cap", accessor: (r) => r.marketCap, align: "right", render: (r) => formatCompactUsd(r.marketCap) },
    {
      key: "capCriteria",
      header: "$18B+ cap",
      accessor: (r) => (r.marketCap >= 18e9 ? 1 : 0),
      align: "right",
      render: (r) => (r.marketCap >= 18e9 ? <span className="text-[var(--status-good)]">✓ met</span> : <span className="text-[var(--status-critical)]">✗ not met</span>),
    },
    {
      key: "earningsCriteria",
      header: "Positive GAAP EPS",
      accessor: (r) => (r.epsTTM > 0 ? 1 : 0),
      align: "right",
      render: (r) => (r.epsTTM > 0 ? <span className="text-[var(--status-good)]">✓ met</span> : <span className="text-[var(--status-critical)]">✗ not met</span>),
    },
    { key: "earningsConsistency", header: "Earnings Consistency", accessor: (r) => r.earningsConsistency, align: "right", render: (r) => formatPercent(r.earningsConsistency, 0) },
  ];

  return (
    <div className="space-y-4">
      <div className="flex gap-2 border-b border-[var(--border)]">
        <button
          onClick={() => setTab("active")}
          className={`px-3 py-2 text-sm border-b-2 -mb-px transition-colors ${tab === "active" ? "border-[var(--series-1)] text-[var(--text-primary)] font-medium" : "border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]"}`}
        >
          Active Constituents ({constituents.length})
        </button>
        <button
          onClick={() => setTab("watchlist")}
          className={`px-3 py-2 text-sm border-b-2 -mb-px transition-colors ${tab === "watchlist" ? "border-[var(--series-1)] text-[var(--text-primary)] font-medium" : "border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]"}`}
        >
          Watchlist / Shadow List ({candidates.length})
        </button>
      </div>

      {tab === "active" && (
        <div className="space-y-3">
          {recentAdditions.length > 0 && (
            <div className="card p-3 text-sm">
              <span className="font-medium text-[var(--status-good)]">Recently added: </span>
              {recentAdditions.map((r, i) => (
                <span key={r.ticker}>
                  {i > 0 && ", "}
                  <Link href={`/stock/${r.ticker}`} className="hover:underline">
                    {r.ticker}
                  </Link>{" "}
                  ({formatDate(r.additionDate)})
                </span>
              ))}
            </div>
          )}
          <div className="flex justify-end">
            <ExportButtons filename="sp500-constituents" sheetName="Constituents" rows={constituents} />
          </div>
          <DataTable columns={constituentColumns} rows={constituents} rowKey={(r) => r.ticker} defaultSortKey="weight" maxHeight="70vh" />
        </div>
      )}

      {tab === "watchlist" && (
        <div className="space-y-3">
          <p className="text-sm text-[var(--text-secondary)]">
            Candidates that meet baseline S&amp;P 500 eligibility screens (US-domiciled, $18B+ market cap, positive GAAP
            earnings) but are not currently index members — a leading indicator of potential future additions ahead of
            the committee&apos;s discretionary review.
          </p>
          <div className="flex justify-end">
            <ExportButtons filename="sp500-shadow-list" sheetName="Shadow List" rows={candidates} />
          </div>
          <DataTable columns={candidateColumns} rows={candidates} rowKey={(r) => r.ticker} defaultSortKey="marketCap" />
        </div>
      )}
    </div>
  );
}
