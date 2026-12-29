"use client";

import { useMemo, useState } from "react";
import CapChangeTreemap, { type TreemapDatum } from "@/components/charts/CapChangeTreemap";
import RelativeStrengthChart from "@/components/charts/RelativeStrengthChart";
import CorrelationHeatmapGrid from "@/components/charts/CorrelationHeatmapGrid";

type Tab = "heatmap" | "relative" | "correlation";

export default function VisualizationsView({
  treemapData,
  tickers,
  relativeStrength,
  correlation,
  defaultCorrelationTickers,
}: {
  treemapData: TreemapDatum[];
  tickers: { ticker: string; name: string }[];
  relativeStrength: Record<string, { date: string; value: number }[]>;
  correlation: { tickers: string[]; matrix: number[][] };
  defaultCorrelationTickers: string[];
}) {
  const [tab, setTab] = useState<Tab>("heatmap");
  const [rsTicker, setRsTicker] = useState(tickers[0]?.ticker ?? "");
  const [corrSelected, setCorrSelected] = useState<Set<string>>(new Set(defaultCorrelationTickers));
  const [corrFilter, setCorrFilter] = useState("");

  const corrIndex = useMemo(() => new Map(correlation.tickers.map((t, i) => [t, i])), [correlation.tickers]);
  const getCorrelation = (a: string, b: string) => {
    const i = corrIndex.get(a);
    const j = corrIndex.get(b);
    if (i === undefined || j === undefined) return 0;
    return correlation.matrix[i][j];
  };
  const orderedSelected = correlation.tickers.filter((t) => corrSelected.has(t));

  function toggleCorrTicker(t: string) {
    setCorrSelected((prev) => {
      const next = new Set(prev);
      if (next.has(t)) next.delete(t);
      else if (next.size < 32) next.add(t);
      return next;
    });
  }

  const filteredTickerOptions = tickers.filter((t) => t.ticker.includes(corrFilter.toUpperCase()) || t.name.toUpperCase().includes(corrFilter.toUpperCase()));

  return (
    <div className="space-y-4">
      <div className="flex gap-2 border-b border-[var(--border)]">
        {(
          [
            ["heatmap", "Index Heatmap"],
            ["relative", "Relative Strength"],
            ["correlation", "Correlation Matrix"],
          ] as [Tab, string][]
        ).map(([key, label]) => (
          <button
            key={key}
            onClick={() => setTab(key)}
            className={`px-3 py-2 text-sm border-b-2 -mb-px transition-colors ${tab === key ? "border-[var(--series-1)] text-[var(--text-primary)] font-medium" : "border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]"}`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "heatmap" && (
        <div className="card p-4">
          <p className="text-xs text-[var(--text-muted)] mb-3">Tile size = market capitalization · tile color = today&apos;s % price change.</p>
          <CapChangeTreemap data={treemapData} height={560} />
        </div>
      )}

      {tab === "relative" && (
        <div className="card p-4">
          <div className="flex items-center gap-2 mb-3">
            <label className="text-xs text-[var(--text-muted)]">Ticker</label>
            <select
              value={rsTicker}
              onChange={(e) => setRsTicker(e.target.value)}
              className="rounded-md border border-[var(--border)] bg-[var(--surface-1)] px-2 py-1 text-sm"
            >
              {tickers.map((t) => (
                <option key={t.ticker} value={t.ticker}>
                  {t.ticker} — {t.name}
                </option>
              ))}
            </select>
          </div>
          <RelativeStrengthChart ticker={rsTicker} data={relativeStrength[rsTicker] ?? []} />
          <p className="mt-2 text-xs text-[var(--text-muted)]">
            {rsTicker} price ÷ S&amp;P 500 (demo) index level, indexed to 100 at the start of the trailing year. A rising
            line means {rsTicker} is outperforming the index; a falling line means it is lagging.
          </p>
        </div>
      )}

      {tab === "correlation" && (
        <div className="card p-4 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <input
              value={corrFilter}
              onChange={(e) => setCorrFilter(e.target.value)}
              placeholder="Search ticker or company…"
              className="rounded-md border border-[var(--border)] bg-[var(--surface-1)] px-2 py-1 text-xs w-56"
            />
            <span className="text-xs text-[var(--text-muted)]">{orderedSelected.length} of 32 max selected</span>
          </div>
          <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
            {filteredTickerOptions.map((t) => (
              <button
                key={t.ticker}
                onClick={() => toggleCorrTicker(t.ticker)}
                className={`rounded-full px-2 py-0.5 text-xs border transition-colors ${
                  corrSelected.has(t.ticker) ? "bg-[var(--series-1)]/10 border-[var(--series-1)] text-[var(--series-1)]" : "border-[var(--border)] text-[var(--text-muted)]"
                }`}
              >
                {t.ticker}
              </button>
            ))}
          </div>
          {orderedSelected.length >= 2 ? (
            <CorrelationHeatmapGrid tickers={orderedSelected} get={getCorrelation} />
          ) : (
            <p className="text-sm text-[var(--text-muted)]">Select at least two tickers to build the correlation matrix.</p>
          )}
        </div>
      )}
    </div>
  );
}
