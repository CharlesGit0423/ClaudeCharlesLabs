import { getConstituents } from "@/lib/data/generate";
import { computeWeights, qualityScore } from "@/lib/calc";
import ScreenerView, { type ScreenerRow } from "@/components/ScreenerView";

export const metadata = { title: "Screener | S&P 500 Analyst" };

export default function ScreenerPage() {
  const universe = getConstituents();
  const weighted = computeWeights(universe);
  const weightByTicker = new Map(weighted.map((w) => [w.company.ticker, w.weight]));

  const rows: ScreenerRow[] = universe.map((c) => ({
    ticker: c.ticker,
    name: c.name,
    sector: c.sector,
    price: c.price,
    changePercent: c.changePercent,
    marketCap: c.marketCap,
    weight: weightByTicker.get(c.ticker) ?? 0,
    peRatio: c.peRatio,
    psRatio: c.psRatio,
    priceToFcf: c.priceToFcf,
    roe: c.roe,
    debtToEquity: c.debtToEquity,
    netMargin: c.netMargin,
    epsTTM: c.epsTTM,
    epsGrowthYoY: c.epsGrowthYoY,
    revenueTTM: c.revenueTTM,
    freeCashFlowTTM: c.freeCashFlowTTM,
    dividendYield: c.dividendYield,
    payoutRatio: c.payoutRatio,
    isDividendAristocrat: c.isDividendAristocrat,
    rsi14: c.rsi14,
    aboveSma200: c.aboveSma200,
    goldenCross: c.goldenCross,
    deathCross: c.deathCross,
    qualityScore: qualityScore(c),
    avgVolume20: c.avgVolume20,
  }));

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold">Multi-Factor Screener</h1>
        <p className="text-sm text-[var(--text-secondary)]">
          Filter all {universe.length} constituents across valuation, quality, growth, dividend and technical metrics.
        </p>
      </div>
      <ScreenerView rows={rows} />
    </div>
  );
}
