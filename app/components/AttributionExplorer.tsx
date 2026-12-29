"use client";

import { useState } from "react";
import ContributionBar from "@/components/charts/ContributionBar";

const PERIODS = ["1D", "1W", "1M", "3M", "6M", "1Y"] as const;
export type Period = (typeof PERIODS)[number];

export interface ContributionRow {
  ticker: string;
  contributionBps: number;
}

export default function AttributionExplorer({ contributionsByPeriod }: { contributionsByPeriod: Record<Period, ContributionRow[]> }) {
  const [period, setPeriod] = useState<Period>("1M");
  const rows = contributionsByPeriod[period];
  const top = [...rows].sort((a, b) => b.contributionBps - a.contributionBps).slice(0, 12);
  const bottom = [...rows].sort((a, b) => a.contributionBps - b.contributionBps).slice(0, 12);

  return (
    <div>
      <div className="flex flex-wrap items-center gap-1.5 mb-3">
        <span className="text-xs text-[var(--text-muted)] mr-1">Period:</span>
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
      <div className="grid md:grid-cols-2 gap-4">
        <div>
          <h3 className="text-xs font-medium text-[var(--status-good)] mb-1.5">Top 12 contributors</h3>
          <ContributionBar data={top} />
        </div>
        <div>
          <h3 className="text-xs font-medium text-[var(--status-critical)] mb-1.5">Top 12 detractors</h3>
          <ContributionBar data={bottom} />
        </div>
      </div>
    </div>
  );
}
