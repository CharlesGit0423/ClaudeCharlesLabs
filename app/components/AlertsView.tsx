"use client";

import { useState } from "react";
import Link from "next/link";
import { SignalBadge } from "@/components/SectorBadge";
import { useLocalStorageState } from "@/lib/hooks/useLocalStorageState";
import { formatCompactNumber, formatDate } from "@/lib/format";

const STORAGE_KEY = "sp500-price-volume-alerts";

type AlertKind = "price_above" | "price_below" | "volume_spike";

interface Alert {
  id: string;
  ticker: string;
  kind: AlertKind;
  threshold: number;
  createdAt: string;
}

export interface AlertableStock {
  ticker: string;
  name: string;
  price: number;
  avgVolume20: number;
  latestVolume: number;
}

const KIND_LABEL: Record<AlertKind, string> = {
  price_above: "Price rises above",
  price_below: "Price falls below",
  volume_spike: "Volume spike (× 20-day avg)",
};

function isTriggered(alert: Alert, stock: AlertableStock): boolean {
  if (alert.kind === "price_above") return stock.price >= alert.threshold;
  if (alert.kind === "price_below") return stock.price <= alert.threshold;
  return stock.latestVolume >= alert.threshold * stock.avgVolume20;
}

export default function AlertsView({ stocks }: { stocks: AlertableStock[] }) {
  const [alerts, setAlerts] = useLocalStorageState<Alert[]>(STORAGE_KEY, []);
  const [ticker, setTicker] = useState(stocks[0]?.ticker ?? "");
  const [kind, setKind] = useState<AlertKind>("price_above");
  const [threshold, setThreshold] = useState(stocks[0]?.price ?? 100);

  const stockByTicker = new Map(stocks.map((s) => [s.ticker, s]));

  function addAlert() {
    if (!ticker || threshold <= 0) return;
    const alert: Alert = { id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, ticker, kind, threshold, createdAt: new Date().toISOString().slice(0, 10) };
    setAlerts([alert, ...alerts]);
  }

  function removeAlert(id: string) {
    setAlerts(alerts.filter((a) => a.id !== id));
  }

  function handleTickerChange(next: string) {
    setTicker(next);
    const s = stockByTicker.get(next);
    if (s && kind !== "volume_spike") setThreshold(Math.round(s.price));
    if (kind === "volume_spike") setThreshold(2);
  }

  function handleKindChange(next: AlertKind) {
    setKind(next);
    const s = stockByTicker.get(ticker);
    if (next === "volume_spike") setThreshold(2);
    else if (s) setThreshold(Math.round(s.price));
  }

  const triggeredCount = alerts.filter((a) => {
    const s = stockByTicker.get(a.ticker);
    return s && isTriggered(a, s);
  }).length;

  return (
    <div className="space-y-4">
      <div className="card p-4">
        <h2 className="text-sm font-medium text-[var(--text-secondary)] mb-3">Create alert</h2>
        <div className="flex flex-wrap items-end gap-2">
          <div>
            <label className="text-xs text-[var(--text-muted)] block mb-1">Ticker</label>
            <select value={ticker} onChange={(e) => handleTickerChange(e.target.value)} className="rounded-md border border-[var(--border)] bg-[var(--surface-1)] px-2 py-1.5 text-sm">
              {stocks.map((s) => (
                <option key={s.ticker} value={s.ticker}>
                  {s.ticker} — {s.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="text-xs text-[var(--text-muted)] block mb-1">Condition</label>
            <select value={kind} onChange={(e) => handleKindChange(e.target.value as AlertKind)} className="rounded-md border border-[var(--border)] bg-[var(--surface-1)] px-2 py-1.5 text-sm">
              {(Object.keys(KIND_LABEL) as AlertKind[]).map((k) => (
                <option key={k} value={k}>
                  {KIND_LABEL[k]}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="text-xs text-[var(--text-muted)] block mb-1">{kind === "volume_spike" ? "Multiplier (×)" : "Price ($)"}</label>
            <input
              type="number"
              step={kind === "volume_spike" ? 0.1 : 0.5}
              value={threshold}
              onChange={(e) => setThreshold(Number(e.target.value))}
              className="w-28 rounded-md border border-[var(--border)] bg-[var(--surface-1)] px-2 py-1.5 text-sm tabular"
            />
          </div>
          <button onClick={addAlert} className="rounded-md bg-[var(--series-1)] text-white px-3 py-1.5 text-sm hover:opacity-90">
            Create alert
          </button>
        </div>
        <p className="mt-3 text-xs text-[var(--text-muted)]">
          Alerts are stored locally in your browser and evaluated against this demo&apos;s static snapshot. In
          production this would register a server-side watch that pushes a notification the moment the condition is
          met.
        </p>
      </div>

      {alerts.length === 0 ? (
        <p className="text-sm text-[var(--text-muted)]">No alerts yet — create one above.</p>
      ) : (
        <div className="card divide-y divide-[var(--border)]">
          <div className="p-3 text-xs text-[var(--text-muted)]">
            {alerts.length} alert{alerts.length === 1 ? "" : "s"} · {triggeredCount} currently triggered
          </div>
          {alerts.map((a) => {
            const s = stockByTicker.get(a.ticker);
            const triggered = s ? isTriggered(a, s) : false;
            return (
              <div key={a.id} className="p-3 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-sm">
                    <Link href={`/stock/${a.ticker}`} className="font-medium hover:underline">
                      {a.ticker}
                    </Link>{" "}
                    <span className="text-[var(--text-secondary)]">
                      {KIND_LABEL[a.kind]} {a.kind === "volume_spike" ? `${a.threshold}×` : `$${a.threshold}`}
                    </span>
                  </div>
                  <div className="text-xs text-[var(--text-muted)]">
                    Created {formatDate(a.createdAt)} · current: {s ? (a.kind === "volume_spike" ? `${formatCompactNumber(s.latestVolume)} vol (${(s.latestVolume / s.avgVolume20).toFixed(1)}× avg)` : `$${s.price.toFixed(2)}`) : "n/a"}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {triggered ? <SignalBadge tone="warning">Triggered</SignalBadge> : <SignalBadge tone="neutral">Watching</SignalBadge>}
                  <button onClick={() => removeAlert(a.id)} className="text-xs text-[var(--text-muted)] hover:text-[var(--status-critical)]">
                    Remove
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
