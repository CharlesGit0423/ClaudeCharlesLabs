import { getConstituents } from "@/lib/data/generate";
import AlertsView from "@/components/AlertsView";

export const metadata = { title: "Alerts | S&P 500 Analyst" };

export default function AlertsPage() {
  const universe = getConstituents();
  const stocks = universe.map((c) => ({ ticker: c.ticker, name: c.name, price: c.price, avgVolume20: c.avgVolume20, latestVolume: c.latestVolume }));

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold">Price &amp; Volume Alerts</h1>
        <p className="text-sm text-[var(--text-secondary)]">Set custom alerts for any constituent — price levels or volume spikes.</p>
      </div>
      <AlertsView stocks={stocks} />
    </div>
  );
}
