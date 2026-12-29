import { getConstituents } from "@/lib/data/generate";
import { computeIndexSeries, computeWeights, correlationMatrix } from "@/lib/calc";
import VisualizationsView from "@/components/VisualizationsView";

export const metadata = { title: "Visualizations | S&P 500 Analyst" };

export default function VisualizationsPage() {
  const universe = getConstituents();
  const weighted = computeWeights(universe);
  const indexSeries = computeIndexSeries(universe);

  const treemapData = weighted.map((w) => ({
    ticker: w.company.ticker,
    sector: w.company.sector,
    marketCap: w.company.marketCap,
    changePercent: w.company.changePercent,
  }));

  const relativeStrength: Record<string, { date: string; value: number }[]> = {};
  for (const c of universe) {
    const ratios = c.history.map((h, i) => h.close / indexSeries[i].capWeighted);
    const base = ratios[0];
    relativeStrength[c.ticker] = c.history.map((h, i) => ({ date: h.date, value: (ratios[i] / base) * 100 }));
  }

  const correlation = correlationMatrix(universe);
  const defaultCorrelationTickers = weighted.slice(0, 20).map((w) => w.company.ticker);

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold">Advanced Visualizations</h1>
        <p className="text-sm text-[var(--text-secondary)]">Heatmap, relative strength and cross-constituent correlation.</p>
      </div>
      <VisualizationsView
        treemapData={treemapData}
        tickers={universe.map((c) => ({ ticker: c.ticker, name: c.name }))}
        relativeStrength={relativeStrength}
        correlation={correlation}
        defaultCorrelationTickers={defaultCorrelationTickers}
      />
    </div>
  );
}
