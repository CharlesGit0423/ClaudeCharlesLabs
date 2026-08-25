import { getConstituents } from "@/lib/data/generate";
import { computeWeights, dailyReturns, periodReturn, type ReturnPeriod } from "@/lib/calc";
import PortfolioView from "@/components/PortfolioView";

export const metadata = { title: "Portfolio Analytics | S&P 500 Analyst" };

const PERIODS: ReturnPeriod[] = ["1M", "3M", "6M", "1Y"];

export default function PortfolioPage() {
  const universe = getConstituents();
  const weighted = computeWeights(universe);

  const universeOptions = universe.map((c) => ({ ticker: c.ticker, name: c.name, sector: c.sector }));
  const benchmarkWeights = weighted.map((w) => ({ ticker: w.company.ticker, weight: w.weight }));

  const returnsByPeriod: Record<string, Record<string, number>> = {};
  for (const period of PERIODS) {
    returnsByPeriod[period] = Object.fromEntries(universe.map((c) => [c.ticker, periodReturn(c, period)]));
  }

  const dailyReturnsByTicker: Record<string, number[]> = {};
  for (const c of universe) dailyReturnsByTicker[c.ticker] = dailyReturns(c);

  const benchmarkDailyReturns = new Array(dailyReturnsByTicker[universe[0].ticker].length).fill(0);
  for (const w of weighted) {
    const series = dailyReturnsByTicker[w.company.ticker];
    for (let i = 0; i < series.length; i++) benchmarkDailyReturns[i] += w.weight * series[i];
  }

  const dates = universe[0].history.slice(1).map((h) => h.date);

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold">Portfolio Performance &amp; Benchmarking</h1>
        <p className="text-sm text-[var(--text-secondary)]">
          Build a hypothetical portfolio from index constituents and benchmark it against the S&amp;P 500. Holdings are
          saved locally in your browser.
        </p>
      </div>
      <PortfolioView
        universeOptions={universeOptions}
        benchmarkWeights={benchmarkWeights}
        returnsByPeriod={returnsByPeriod as Record<"1M" | "3M" | "6M" | "1Y", Record<string, number>>}
        dailyReturnsByTicker={dailyReturnsByTicker}
        benchmarkDailyReturns={benchmarkDailyReturns}
        dates={dates}
      />
    </div>
  );
}
