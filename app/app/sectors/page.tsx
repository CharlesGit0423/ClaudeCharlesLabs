import { getConstituents } from "@/lib/data/generate";
import { computeSectorStats, computeWeights, periodReturn, type ReturnPeriod } from "@/lib/calc";
import SectorExplorer, { type SectorSummary, type StockReturnRow } from "@/components/SectorExplorer";

export const metadata = { title: "Sector Benchmarking | S&P 500 Analyst" };

const PERIODS: ReturnPeriod[] = ["1M", "3M", "1Y"];

export default function SectorsPage() {
  const universe = getConstituents();
  const weighted = computeWeights(universe);
  const sectorStats = computeSectorStats(universe, "1M");

  const sectorSummaries: SectorSummary[] = sectorStats.map((s) => ({
    sector: s.sector,
    weight: s.weight,
    memberCount: s.memberCount,
    totalMarketCap: weighted.filter((w) => w.company.sector === s.sector).reduce((sum, w) => sum + w.company.marketCap, 0),
  }));

  const returnsByPeriod: Record<string, StockReturnRow[]> = {};
  for (const period of PERIODS) {
    returnsByPeriod[period] = universe.map((c) => ({ ticker: c.ticker, name: c.name, sector: c.sector, return: periodReturn(c, period) }));
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold">Sector Benchmarking (GICS)</h1>
        <p className="text-sm text-[var(--text-secondary)]">
          All constituents grouped into the 11 GICS sectors. Select a sector to compare individual stock performance
          against its sector average.
        </p>
      </div>
      <SectorExplorer sectorSummaries={sectorSummaries} returnsByPeriod={returnsByPeriod as Record<"1M" | "3M" | "1Y", StockReturnRow[]>} />
    </div>
  );
}
