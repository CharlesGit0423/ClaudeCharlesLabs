"use client";

import { useLocalStorageState } from "@/lib/hooks/useLocalStorageState";

const STORAGE_KEY = "sp500-rebalance-alerts-enabled";

export default function RebalanceAlertToggle() {
  const [enabled, setEnabled] = useLocalStorageState(STORAGE_KEY, false);

  return (
    <div className="card p-4 flex items-center justify-between gap-4">
      <div>
        <div className="text-sm font-medium">Inclusion / exclusion push alerts</div>
        <div className="text-xs text-[var(--text-secondary)] mt-0.5">
          Get notified when S&amp;P Dow Jones Indices announces quarterly rebalancing changes (typically the 2nd Friday
          of March, June, September and December). Alerts are simulated locally in this demo — production would
          register a push subscription with a notification service.
        </div>
      </div>
      <button
        onClick={() => setEnabled(!enabled)}
        role="switch"
        aria-checked={enabled}
        className={`shrink-0 relative h-6 w-11 rounded-full transition-colors ${enabled ? "bg-[var(--series-1)]" : "bg-[var(--surface-2)] border border-[var(--border)]"}`}
      >
        <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${enabled ? "translate-x-5" : "translate-x-0.5"}`} />
      </button>
    </div>
  );
}
