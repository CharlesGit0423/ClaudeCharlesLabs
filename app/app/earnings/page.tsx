import { getConstituents, DATASET_ASOF } from "@/lib/data/generate";
import { daysUntil } from "@/lib/format";
import EarningsView, { type EarningsRow } from "@/components/EarningsView";

export const metadata = { title: "Earnings Dashboard | S&P 500 Analyst" };

export default function EarningsPage() {
  const universe = getConstituents();

  const rows: EarningsRow[] = universe
    .map((c) => ({
      ticker: c.ticker,
      name: c.name,
      sector: c.sector,
      marketCap: c.marketCap,
      nextEarningsDate: c.nextEarningsDate,
      daysUntil: daysUntil(c.nextEarningsDate, DATASET_ASOF),
      lastEpsSurprisePercent: c.lastEpsSurprisePercent,
    }))
    .sort((a, b) => a.daysUntil - b.daysUntil);

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold">Earnings Season Dashboard</h1>
        <p className="text-sm text-[var(--text-secondary)]">Upcoming earnings dates across all {universe.length} constituents, sortable by market cap, sector or report date.</p>
      </div>
      <EarningsView rows={rows} />
    </div>
  );
}
