import Link from "next/link";
import { notFound } from "next/navigation";
import { getConstituents, getShadowCandidates } from "@/lib/data/generate";
import { computeWeights, computeContributions, periodReturn, qualityScore, rollingSma } from "@/lib/calc";
import { formatCompactUsd, formatCompactNumber, formatDate, formatPercent, signClass, signPrefix } from "@/lib/format";
import StatTile from "@/components/StatTile";
import SectorBadge, { SignalBadge } from "@/components/SectorBadge";
import StockPriceChart from "@/components/charts/StockPriceChart";

export async function generateMetadata({ params }: PageProps<"/stock/[ticker]">) {
  const { ticker } = await params;
  return { title: `${ticker.toUpperCase()} | S&P 500 Analyst` };
}

export default async function StockDetailPage({ params }: PageProps<"/stock/[ticker]">) {
  const { ticker: rawTicker } = await params;
  const ticker = rawTicker.toUpperCase();
  const universe = getConstituents();
  const candidates = getShadowCandidates();

  const company = universe.find((c) => c.ticker === ticker) ?? candidates.find((c) => c.ticker === ticker);
  if (!company) notFound();

  const isCandidate = !universe.some((c) => c.ticker === ticker);
  const weighted = computeWeights(universe);
  const weightEntry = weighted.find((w) => w.company.ticker === ticker);
  const rank = weightEntry ? weighted.indexOf(weightEntry) + 1 : null;

  const contribution1M = isCandidate ? null : computeContributions(universe, "1M").find((r) => r.company.ticker === ticker);

  const sectorPeers = universe.filter((c) => c.sector === company.sector);
  const sectorAvgReturn1M = sectorPeers.reduce((s, c) => s + periodReturn(c, "1M"), 0) / sectorPeers.length;
  const stockReturn1M = periodReturn(company, "1M");

  const sma50Series = rollingSma(company.history.map((h) => h.close), 50);
  const sma200Series = rollingSma(company.history.map((h) => h.close), 200);
  const chartData = company.history.map((h, i) => ({ date: h.date, close: h.close, sma50: sma50Series[i], sma200: sma200Series[i] }));

  const quality = qualityScore(company);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <h1 className="text-2xl font-semibold">{company.ticker}</h1>
            <SectorBadge sector={company.sector} />
            {isCandidate && <SignalBadge tone="warning">Shadow list — not an index member</SignalBadge>}
            {company.isDividendAristocrat && <SignalBadge tone="good">Dividend Aristocrat</SignalBadge>}
          </div>
          <p className="text-sm text-[var(--text-secondary)]">
            {company.name} · {company.subIndustry}
          </p>
        </div>
        <div className="text-right">
          <div className="text-2xl font-semibold tabular">${company.price.toFixed(2)}</div>
          <div className={`text-sm tabular ${signClass(company.changePercent)}`}>
            {signPrefix(company.changePercent)}
            {company.changePercent.toFixed(2)}% today
          </div>
        </div>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <StatTile label="Market cap" value={formatCompactUsd(company.marketCap)} sub={rank ? `#${rank} by index weight` : undefined} />
        <StatTile label="Index weight" value={weightEntry ? formatPercent(weightEntry.weight, 3) : "n/a — not a member"} />
        <StatTile
          label="1M contribution"
          value={contribution1M ? `${(contribution1M.contribution * 10_000).toFixed(1)}bp` : "n/a"}
          sub={contribution1M ? "index points, 1M" : undefined}
        />
        <StatTile label="Quality score" value={String(quality)} sub="0–100, proprietary blend" />
      </div>

      <div className="card p-4">
        <h2 className="text-sm font-medium text-[var(--text-secondary)] mb-3">Price — trailing year with 50/200-day moving averages</h2>
        <StockPriceChart data={chartData} />
      </div>

      <div className="grid lg:grid-cols-2 gap-4">
        <div className="card p-4">
          <h2 className="text-sm font-medium text-[var(--text-secondary)] mb-3">Fundamentals</h2>
          <dl className="grid grid-cols-2 gap-y-2 text-sm">
            <Metric label="P/E ratio" value={company.peRatio.toFixed(1)} />
            <Metric label="P/S ratio" value={company.psRatio.toFixed(1)} />
            <Metric label="Price / FCF" value={company.priceToFcf.toFixed(1)} />
            <Metric label="Return on equity" value={formatPercent(company.roe, 1)} />
            <Metric label="Debt / equity" value={company.debtToEquity.toFixed(2)} />
            <Metric label="Net margin" value={formatPercent(company.netMargin, 1)} />
            <Metric label="EPS (TTM)" value={`$${company.epsTTM.toFixed(2)}`} />
            <Metric label="EPS growth YoY" value={`${signPrefix(company.epsGrowthYoY)}${company.epsGrowthYoY.toFixed(1)}%`} valueClassName={signClass(company.epsGrowthYoY)} />
            <Metric label="Revenue (TTM)" value={formatCompactUsd(company.revenueTTM)} />
            <Metric label="Free cash flow (TTM)" value={formatCompactUsd(company.freeCashFlowTTM)} />
            <Metric label="Dividend yield" value={formatPercent(company.dividendYield, 2)} />
            <Metric label="Payout ratio" value={company.payoutRatio ? formatPercent(company.payoutRatio, 0) : "—"} />
          </dl>
        </div>

        <div className="card p-4">
          <h2 className="text-sm font-medium text-[var(--text-secondary)] mb-3">Technicals &amp; signals</h2>
          <dl className="grid grid-cols-2 gap-y-2 text-sm mb-3">
            <Metric label="RSI (14)" value={company.rsi14.toFixed(0)} />
            <Metric label="50-day MA" value={`$${company.sma50.toFixed(2)}`} />
            <Metric label="200-day MA" value={`$${company.sma200.toFixed(2)}`} />
            <Metric label="20-day avg volume" value={formatCompactNumber(company.avgVolume20)} />
            <Metric label="Latest volume" value={formatCompactNumber(company.latestVolume)} />
            <Metric label="Next earnings" value={formatDate(company.nextEarningsDate)} />
          </dl>
          <div className="flex flex-wrap gap-1.5">
            {company.aboveSma200 ? <SignalBadge tone="good">Above 200DMA</SignalBadge> : <SignalBadge tone="critical">Below 200DMA</SignalBadge>}
            {company.rsi14 < 30 && <SignalBadge tone="good">RSI oversold</SignalBadge>}
            {company.rsi14 > 70 && <SignalBadge tone="warning">RSI overbought</SignalBadge>}
            {company.goldenCross && <SignalBadge tone="good">Golden cross</SignalBadge>}
            {company.deathCross && <SignalBadge tone="critical">Death cross</SignalBadge>}
            {company.latestVolume >= company.avgVolume20 * 2 && <SignalBadge tone="warning">Volume spike</SignalBadge>}
          </div>

          {!isCandidate && (
            <div className="mt-4 pt-4 border-t border-[var(--border)] text-sm">
              <div className="text-xs text-[var(--text-muted)] mb-1">vs. {company.sector} sector average (1M)</div>
              <div className="flex items-center gap-3">
                <span className={signClass(stockReturn1M)}>
                  {company.ticker}: {signPrefix(stockReturn1M * 100)}
                  {formatPercent(stockReturn1M, 2)}
                </span>
                <span className="text-[var(--text-muted)]">vs</span>
                <span className={signClass(sectorAvgReturn1M)}>
                  sector avg: {signPrefix(sectorAvgReturn1M * 100)}
                  {formatPercent(sectorAvgReturn1M, 2)}
                </span>
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="flex gap-4 text-sm">
        <Link href="/screener" className="text-[var(--series-1)] hover:underline">
          ← Back to screener
        </Link>
        <Link href="/portfolio" className="text-[var(--series-1)] hover:underline">
          Add to portfolio →
        </Link>
        <Link href="/alerts" className="text-[var(--series-1)] hover:underline">
          Set an alert →
        </Link>
      </div>
    </div>
  );
}

function Metric({ label, value, valueClassName }: { label: string; value: string; valueClassName?: string }) {
  return (
    <div>
      <dt className="text-xs text-[var(--text-muted)]">{label}</dt>
      <dd className={`tabular font-medium ${valueClassName ?? ""}`}>{value}</dd>
    </div>
  );
}
