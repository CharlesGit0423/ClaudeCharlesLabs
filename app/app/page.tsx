import Link from "next/link";
import { getConstituents, getShadowCandidates, DATASET_ASOF } from "@/lib/data/generate";
import { computeWeights, computeContributions, computeSectorStats, computeIndexSeries, topNConcentration, nextRebalanceDates } from "@/lib/calc";
import { formatCompactUsd, formatPercent, formatDate, daysUntil, signClass, signPrefix } from "@/lib/format";
import StatTile from "@/components/StatTile";
import IndexLevelChart from "@/components/charts/IndexLevelChart";
import SectorReturnBar from "@/components/charts/SectorReturnBar";
import CapChangeTreemap from "@/components/charts/CapChangeTreemap";

export const metadata = { title: "Dashboard | S&P 500 Analyst" };

export default function DashboardPage() {
  const constituents = getConstituents();
  const weighted = computeWeights(constituents);
  const totalMarketCap = constituents.reduce((s, c) => s + c.marketCap, 0);
  const top10 = topNConcentration(constituents, 10);
  const contributions1D = computeContributions(constituents, "1D");
  const sectorStats = computeSectorStats(constituents, "1M");
  const indexSeries = computeIndexSeries(constituents);
  const nextEvent = nextRebalanceDates(DATASET_ASOF)[0];
  const shadowCount = getShadowCandidates().length;

  const avgChange = contributions1D.reduce((s, r) => s + r.company.changePercent, 0) / contributions1D.length;
  const indexLevel = indexSeries[indexSeries.length - 1].capWeighted;
  const indexLevelPrev = indexSeries[indexSeries.length - 2].capWeighted;
  const indexChangePct = ((indexLevel - indexLevelPrev) / indexLevelPrev) * 100;

  const earningsThisWeek = constituents.filter((c) => {
    const d = daysUntil(c.nextEarningsDate, DATASET_ASOF);
    return d >= 0 && d <= 7;
  }).length;

  const topGainers = [...contributions1D].sort((a, b) => b.company.changePercent - a.company.changePercent).slice(0, 5);
  const topLosers = [...contributions1D].sort((a, b) => a.company.changePercent - b.company.changePercent).slice(0, 5);

  const treemapData = weighted.slice(0, 40).map((w) => ({
    ticker: w.company.ticker,
    sector: w.company.sector,
    marketCap: w.company.marketCap,
    changePercent: w.company.changePercent,
  }));

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold">Dashboard</h1>
        <p className="text-sm text-[var(--text-secondary)]">As of {formatDate(DATASET_ASOF.toISOString().slice(0, 10))} · {constituents.length} constituents</p>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <StatTile label="Index level (demo)" value={indexLevel.toFixed(2)} sub={`${signPrefix(indexChangePct)}${indexChangePct.toFixed(2)}% today`} subClassName={signClass(indexChangePct)} />
        <StatTile label="Total market cap" value={formatCompactUsd(totalMarketCap)} sub={`avg constituent chg ${signPrefix(avgChange)}${avgChange.toFixed(2)}%`} subClassName={signClass(avgChange)} />
        <StatTile label="Top 10 concentration" value={formatPercent(top10, 1)} sub="share of float-adj. index cap" />
        <StatTile label="Watchlist candidates" value={String(shadowCount)} sub="meet $18B+ / positive-earnings screen" />
      </div>

      <div className="grid lg:grid-cols-3 gap-4">
        <div className="card p-4 lg:col-span-2">
          <div className="flex items-center justify-between mb-2">
            <h2 className="text-sm font-medium text-[var(--text-secondary)]">Index level — trailing year (cap-weighted)</h2>
            <Link href="/attribution" className="text-xs text-[var(--series-1)] hover:underline">
              Cap vs. equal-weight →
            </Link>
          </div>
          <IndexLevelChart data={indexSeries} />
        </div>

        <div className="card p-4">
          <div className="flex items-center justify-between mb-2">
            <h2 className="text-sm font-medium text-[var(--text-secondary)]">Next rebalance</h2>
            <Link href="/rebalancing" className="text-xs text-[var(--series-1)] hover:underline">
              Calendar →
            </Link>
          </div>
          {nextEvent && (
            <div className="space-y-3">
              <div>
                <div className="text-xs text-[var(--text-muted)]">Announcement (2nd Friday)</div>
                <div className="text-lg font-semibold tabular">{formatDate(nextEvent.announcementDate.toISOString().slice(0, 10))}</div>
                <div className="text-xs text-[var(--text-muted)]">{daysUntil(nextEvent.announcementDate.toISOString().slice(0, 10), DATASET_ASOF)} days away</div>
              </div>
              <div>
                <div className="text-xs text-[var(--text-muted)]">Effective (3rd Friday)</div>
                <div className="text-lg font-semibold tabular">{formatDate(nextEvent.effectiveDate.toISOString().slice(0, 10))}</div>
              </div>
            </div>
          )}
          <div className="mt-4 pt-4 border-t border-[var(--border)]">
            <div className="text-xs text-[var(--text-muted)]">Earnings this week</div>
            <div className="text-lg font-semibold tabular">{earningsThisWeek} constituents</div>
            <Link href="/earnings" className="text-xs text-[var(--series-1)] hover:underline">
              Earnings dashboard →
            </Link>
          </div>
        </div>
      </div>

      <div className="grid lg:grid-cols-2 gap-4">
        <div className="card p-4">
          <div className="flex items-center justify-between mb-2">
            <h2 className="text-sm font-medium text-[var(--text-secondary)]">Sector performance (1M, cap-weighted)</h2>
            <Link href="/sectors" className="text-xs text-[var(--series-1)] hover:underline">
              Sector detail →
            </Link>
          </div>
          <SectorReturnBar data={sectorStats} />
        </div>

        <div className="card p-4">
          <h2 className="text-sm font-medium text-[var(--text-secondary)] mb-3">Movers driving the index today</h2>
          <div className="grid grid-cols-2 gap-4 text-sm">
            <div>
              <div className="text-xs text-[var(--status-good)] font-medium mb-1.5">Top contributors</div>
              <ul className="space-y-1.5">
                {topGainers.map((r) => (
                  <li key={r.company.ticker} className="flex justify-between">
                    <Link href={`/stock/${r.company.ticker}`} className="hover:underline">
                      {r.company.ticker}
                    </Link>
                    <span className={`tabular ${signClass(r.company.changePercent)}`}>
                      {signPrefix(r.company.changePercent)}
                      {r.company.changePercent.toFixed(2)}%
                    </span>
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <div className="text-xs text-[var(--status-critical)] font-medium mb-1.5">Top detractors</div>
              <ul className="space-y-1.5">
                {topLosers.map((r) => (
                  <li key={r.company.ticker} className="flex justify-between">
                    <Link href={`/stock/${r.company.ticker}`} className="hover:underline">
                      {r.company.ticker}
                    </Link>
                    <span className={`tabular ${signClass(r.company.changePercent)}`}>
                      {signPrefix(r.company.changePercent)}
                      {r.company.changePercent.toFixed(2)}%
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      </div>

      <div className="card p-4">
        <div className="flex items-center justify-between mb-2">
          <h2 className="text-sm font-medium text-[var(--text-secondary)]">Index heatmap — top 40 by market cap</h2>
          <Link href="/visualizations" className="text-xs text-[var(--series-1)] hover:underline">
            Full heatmap →
          </Link>
        </div>
        <CapChangeTreemap data={treemapData} height={360} />
      </div>
    </div>
  );
}
