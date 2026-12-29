import { getConstituents } from "@/lib/data/generate";
import TechnicalScanView, { type TechnicalRow } from "@/components/TechnicalScanView";

export const metadata = { title: "Technical Scan | S&P 500 Analyst" };

export default function TechnicalPage() {
  const universe = getConstituents();

  const rows: TechnicalRow[] = universe.map((c) => ({
    ticker: c.ticker,
    name: c.name,
    sector: c.sector,
    price: c.price,
    changePercent: c.changePercent,
    sma50: c.sma50,
    sma200: c.sma200,
    rsi14: c.rsi14,
    aboveSma200: c.aboveSma200,
    goldenCross: c.goldenCross,
    deathCross: c.deathCross,
    volumeSpike: c.latestVolume >= c.avgVolume20 * 2,
    avgVolume20: c.avgVolume20,
    latestVolume: c.latestVolume,
  }));

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold">Technical Signal Scan</h1>
        <p className="text-sm text-[var(--text-secondary)]">Automated technical scans across every constituent.</p>
      </div>
      <TechnicalScanView rows={rows} />
    </div>
  );
}
