import { getConstituents } from "@/lib/data/generate";
import { computeContributions, computeIndexSeries, computeWeights, topNConcentration, type ReturnPeriod } from "@/lib/calc";
import { formatPercent } from "@/lib/format";
import StatTile from "@/components/StatTile";
import AttributionExplorer, { type ContributionRow, type Period } from "@/components/AttributionExplorer";
import CapVsEqualChart from "@/components/charts/CapVsEqualChart";
import ConcentrationCurve from "@/components/charts/ConcentrationCurve";

export const metadata = { title: "Attribution | S&P 500 Analyst" };

const PERIODS: ReturnPeriod[] = ["1D", "1W", "1M", "3M", "6M", "1Y"];

export default function AttributionPage() {
  const universe = getConstituents();
  const weighted = computeWeights(universe);
  const indexSeries = computeIndexSeries(universe);

  const contributionsByPeriod: Record<string, ContributionRow[]> = {};
  for (const period of PERIODS) {
    contributionsByPeriod[period] = computeContributions(universe, period).map((r) => ({ ticker: r.company.ticker, contributionBps: r.contribution * 10_000 }));
  }

  const top10 = topNConcentration(universe, 10);
  const top25 = topNConcentration(universe, 25);
  const top50 = topNConcentration(universe, 50);

  const cumulativeWeights: number[] = [];
  for (const w of weighted) {
    cumulativeWeights.push((cumulativeWeights[cumulativeWeights.length - 1] ?? 0) + w.weight);
  }

  const lastPoint = indexSeries[indexSeries.length - 1];
  const spreadBps = (lastPoint.capWeighted - lastPoint.equalWeighted) * 100;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold">Return Attribution &amp; Concentration</h1>
        <p className="text-sm text-[var(--text-secondary)]">
          Which constituents are driving the index, how concentrated the index has become, and whether performance is
          being carried by a handful of mega-caps.
        </p>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <StatTile label="Top 10 concentration" value={formatPercent(top10, 1)} />
        <StatTile label="Top 25 concentration" value={formatPercent(top25, 1)} />
        <StatTile label="Top 50 concentration" value={formatPercent(top50, 1)} />
        <StatTile
          label="Cap vs. equal-weight spread"
          value={`${spreadBps >= 0 ? "+" : ""}${spreadBps.toFixed(0)}bp`}
          sub={spreadBps >= 0 ? "mega-caps outperforming" : "broad market outperforming"}
        />
      </div>

      <div className="card p-4">
        <h2 className="text-sm font-medium text-[var(--text-secondary)] mb-1">Return contribution (weight × return)</h2>
        <p className="text-xs text-[var(--text-muted)] mb-3">Contribution is expressed in basis points of total index return for the selected period.</p>
        <AttributionExplorer contributionsByPeriod={contributionsByPeriod as Record<Period, ContributionRow[]>} />
      </div>

      <div className="card p-4">
        <h2 className="text-sm font-medium text-[var(--text-secondary)] mb-3">Market-cap weighted vs. equal-weighted index</h2>
        <CapVsEqualChart data={indexSeries} />
      </div>

      <div className="card p-4">
        <h2 className="text-sm font-medium text-[var(--text-secondary)] mb-1">Concentration curve</h2>
        <p className="text-xs text-[var(--text-muted)] mb-3">Cumulative share of total float-adjusted index weight held by the N largest constituents.</p>
        <ConcentrationCurve cumulativeWeights={cumulativeWeights} />
      </div>
    </div>
  );
}
