import { getConstituents, getShadowCandidates, DATASET_ASOF } from "@/lib/data/generate";
import { computeWeights } from "@/lib/calc";
import { daysUntil } from "@/lib/format";
import ConstituentsView, { type CandidateRow, type ConstituentRow } from "@/components/ConstituentsView";

export const metadata = { title: "Constituents | S&P 500 Analyst" };

export default function ConstituentsPage() {
  const universe = getConstituents();
  const weighted = computeWeights(universe);
  const weightByTicker = new Map(weighted.map((w) => [w.company.ticker, w.weight]));

  const constituents: ConstituentRow[] = universe.map((c) => ({
    ticker: c.ticker,
    name: c.name,
    sector: c.sector,
    price: c.price,
    changePercent: c.changePercent,
    marketCap: c.marketCap,
    weight: weightByTicker.get(c.ticker) ?? 0,
    additionDate: c.additionDate,
  }));

  const recentAdditions = constituents
    .filter((c) => daysUntil(c.additionDate, DATASET_ASOF) >= -150)
    .sort((a, b) => b.additionDate.localeCompare(a.additionDate));

  const candidates: CandidateRow[] = getShadowCandidates().map((c) => ({
    ticker: c.ticker,
    name: c.name,
    sector: c.sector,
    marketCap: c.marketCap,
    epsTTM: c.epsTTM,
    earningsConsistency: c.earningsConsistency,
  }));

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold">Constituent Management</h1>
        <p className="text-sm text-[var(--text-secondary)]">
          Automated index membership tracking and a shadow list of eligibility candidates.
        </p>
      </div>
      <ConstituentsView constituents={constituents} candidates={candidates} recentAdditions={recentAdditions} />
    </div>
  );
}
