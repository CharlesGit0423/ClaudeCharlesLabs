"use client";

import { useMemo, useState } from "react";
import { aggregateBySector, buildCorrelationMatrix, computeBetaAlpha, brinsonAttribution, type TickerFlow } from "@/lib/calc";
import type { Sector } from "@/lib/data/companies";
import { useLocalStorageState } from "@/lib/hooks/useLocalStorageState";
import { formatPercent, signClass, signPrefix } from "@/lib/format";
import StatTile from "@/components/StatTile";
import PortfolioBenchmarkChart from "@/components/charts/PortfolioBenchmarkChart";
import SectorAllocationBar from "@/components/charts/SectorAllocationBar";
import CorrelationHeatmapGrid from "@/components/charts/CorrelationHeatmapGrid";

const STORAGE_KEY = "sp500-portfolio-holdings";
const PERIODS = ["1M", "3M", "6M", "1Y"] as const;
type Period = (typeof PERIODS)[number];

interface Holding {
  ticker: string;
  weightPct: number;
}

export default function PortfolioView({
  universeOptions,
  benchmarkWeights,
  returnsByPeriod,
  dailyReturnsByTicker,
  benchmarkDailyReturns,
  dates,
}: {
  universeOptions: { ticker: string; name: string; sector: Sector }[];
  benchmarkWeights: { ticker: string; weight: number }[];
  returnsByPeriod: Record<Period, Record<string, number>>;
  dailyReturnsByTicker: Record<string, number[]>;
  benchmarkDailyReturns: number[];
  dates: string[];
}) {
  const [holdings, setHoldings] = useLocalStorageState<Holding[]>(STORAGE_KEY, []);
  const [pickTicker, setPickTicker] = useState(universeOptions[0]?.ticker ?? "");
  const [pickWeight, setPickWeight] = useState(10);
  const [period, setPeriod] = useState<Period>("1Y");

  const universeMap = useMemo(() => new Map(universeOptions.map((u) => [u.ticker, u])), [universeOptions]);

  function addHolding() {
    if (!pickTicker || pickWeight <= 0) return;
    const existing = holdings.find((h) => h.ticker === pickTicker);
    if (existing) setHoldings(holdings.map((h) => (h.ticker === pickTicker ? { ...h, weightPct: pickWeight } : h)));
    else setHoldings([...holdings, { ticker: pickTicker, weightPct: pickWeight }]);
  }

  function removeHolding(ticker: string) {
    setHoldings(holdings.filter((h) => h.ticker !== ticker));
  }

  function loadSamplePortfolio() {
    setHoldings([
      { ticker: "AAPL", weightPct: 15 },
      { ticker: "MSFT", weightPct: 15 },
      { ticker: "NVDA", weightPct: 15 },
      { ticker: "JPM", weightPct: 10 },
      { ticker: "UNH", weightPct: 10 },
      { ticker: "HD", weightPct: 10 },
      { ticker: "XOM", weightPct: 10 },
      { ticker: "PG", weightPct: 15 },
    ]);
  }

  const totalPct = holdings.reduce((s, h) => s + h.weightPct, 0);
  const normalized = holdings
    .filter((h) => universeMap.has(h.ticker))
    .map((h) => ({ ticker: h.ticker, sector: universeMap.get(h.ticker)!.sector, weight: totalPct > 0 ? h.weightPct / totalPct : 0 }));

  const portfolioDailyReturns = useMemo(() => {
    const n = benchmarkDailyReturns.length;
    const out = new Array(n).fill(0);
    for (const h of normalized) {
      const series = dailyReturnsByTicker[h.ticker];
      if (!series) continue;
      for (let i = 0; i < n; i++) out[i] += h.weight * (series[i] ?? 0);
    }
    return out;
  }, [normalized, dailyReturnsByTicker, benchmarkDailyReturns.length]);

  const betaAlpha = useMemo(
    () => (normalized.length > 0 ? computeBetaAlpha(portfolioDailyReturns, benchmarkDailyReturns) : null),
    [portfolioDailyReturns, benchmarkDailyReturns, normalized.length]
  );

  const cumulative = useMemo(() => {
    let p = 100;
    let b = 100;
    const portfolio: number[] = [];
    const benchmark: number[] = [];
    for (let i = 0; i < benchmarkDailyReturns.length; i++) {
      p *= 1 + portfolioDailyReturns[i];
      b *= 1 + benchmarkDailyReturns[i];
      portfolio.push(p);
      benchmark.push(b);
    }
    return { portfolio, benchmark };
  }, [portfolioDailyReturns, benchmarkDailyReturns]);

  const attribution = useMemo(() => {
    const periodReturns = returnsByPeriod[period];
    const portfolioRows: TickerFlow[] = normalized.map((h) => ({ ticker: h.ticker, sector: h.sector, weight: h.weight, return: periodReturns[h.ticker] ?? 0 }));
    const benchmarkRows: TickerFlow[] = benchmarkWeights.map((w) => ({
      ticker: w.ticker,
      sector: universeMap.get(w.ticker)!.sector,
      weight: w.weight,
      return: periodReturns[w.ticker] ?? 0,
    }));
    return brinsonAttribution(aggregateBySector(portfolioRows), aggregateBySector(benchmarkRows));
  }, [normalized, benchmarkWeights, returnsByPeriod, period, universeMap]);

  const correlation = useMemo(() => {
    const tickers = normalized.map((h) => h.ticker);
    return buildCorrelationMatrix(tickers, tickers.map((t) => dailyReturnsByTicker[t] ?? []));
  }, [normalized, dailyReturnsByTicker]);
  const corrIndex = new Map(correlation.tickers.map((t, i) => [t, i]));

  return (
    <div className="space-y-6">
      <div className="card p-4">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-sm font-medium text-[var(--text-secondary)]">Build your portfolio</h2>
          <button onClick={loadSamplePortfolio} className="text-xs text-[var(--series-1)] hover:underline">
            Load sample portfolio
          </button>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <div>
            <label className="text-xs text-[var(--text-muted)] block mb-1">Ticker</label>
            <select value={pickTicker} onChange={(e) => setPickTicker(e.target.value)} className="rounded-md border border-[var(--border)] bg-[var(--surface-1)] px-2 py-1.5 text-sm">
              {universeOptions.map((u) => (
                <option key={u.ticker} value={u.ticker}>
                  {u.ticker} — {u.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="text-xs text-[var(--text-muted)] block mb-1">Weight %</label>
            <input
              type="number"
              min={0.5}
              step={0.5}
              value={pickWeight}
              onChange={(e) => setPickWeight(Number(e.target.value))}
              className="w-24 rounded-md border border-[var(--border)] bg-[var(--surface-1)] px-2 py-1.5 text-sm tabular"
            />
          </div>
          <button onClick={addHolding} className="rounded-md bg-[var(--series-1)] text-white px-3 py-1.5 text-sm hover:opacity-90">
            Add / update holding
          </button>
        </div>

        {holdings.length > 0 && (
          <div className="mt-4">
            <div className="text-xs text-[var(--text-muted)] mb-1.5">
              {holdings.length} holdings · {totalPct.toFixed(1)}% allocated {totalPct !== 100 && "(normalized to 100% for analysis)"}
            </div>
            <ul className="flex flex-wrap gap-2">
              {holdings.map((h) => (
                <li key={h.ticker} className="flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface-2)] pl-2.5 pr-1 py-1 text-xs">
                  {h.ticker} · {h.weightPct}%
                  <button onClick={() => removeHolding(h.ticker)} className="rounded-full px-1.5 text-[var(--text-muted)] hover:text-[var(--status-critical)]" aria-label={`Remove ${h.ticker}`}>
                    ×
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {normalized.length === 0 ? (
        <p className="text-sm text-[var(--text-muted)]">Add at least one holding above to see beta/alpha, attribution and correlation analysis.</p>
      ) : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <StatTile label="Portfolio beta" value={betaAlpha ? betaAlpha.beta.toFixed(2) : "—"} sub="vs. S&P 500 (demo)" />
            <StatTile
              label="Annualized alpha"
              value={betaAlpha ? `${betaAlpha.alphaAnnualizedPercent >= 0 ? "+" : ""}${betaAlpha.alphaAnnualizedPercent.toFixed(2)}%` : "—"}
              subClassName={betaAlpha ? signClass(betaAlpha.alphaAnnualizedPercent) : undefined}
            />
            <StatTile label="R²" value={betaAlpha ? betaAlpha.rSquared.toFixed(2) : "—"} sub="fit to benchmark" />
            <StatTile
              label="1Y portfolio return"
              value={`${signPrefix(cumulative.portfolio[cumulative.portfolio.length - 1] - 100)}${(cumulative.portfolio[cumulative.portfolio.length - 1] - 100).toFixed(1)}%`}
              subClassName={signClass(cumulative.portfolio[cumulative.portfolio.length - 1] - 100)}
            />
          </div>

          <div className="card p-4">
            <h2 className="text-sm font-medium text-[var(--text-secondary)] mb-3">Portfolio vs. S&amp;P 500 — trailing year</h2>
            <PortfolioBenchmarkChart dates={dates} portfolio={cumulative.portfolio} benchmark={cumulative.benchmark} />
          </div>

          <div className="card p-4">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-sm font-medium text-[var(--text-secondary)]">Attribution: allocation vs. security selection</h2>
              <div className="flex gap-1.5">
                {PERIODS.map((p) => (
                  <button
                    key={p}
                    onClick={() => setPeriod(p)}
                    className={`rounded-md px-2.5 py-1 text-xs border transition-colors ${period === p ? "bg-[var(--series-1)] text-white border-[var(--series-1)]" : "border-[var(--border)] text-[var(--text-secondary)] hover:bg-[var(--surface-2)]"}`}
                  >
                    {p}
                  </button>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-4">
              <StatTile label="Total effect" value={formatPercent(attribution.totalAllocation + attribution.totalSelection, 2)} />
              <StatTile label="Allocation effect" value={formatPercent(attribution.totalAllocation, 2)} sub="sector over/underweights" />
              <StatTile label="Selection effect" value={formatPercent(attribution.totalSelection, 2)} sub="stock picking within sector" />
              <StatTile label="Benchmark return" value={formatPercent(attribution.benchmarkTotalReturn, 2)} sub={period} />
            </div>
            <SectorAllocationBar data={attribution.rows.map((r) => ({ sector: r.sector, portfolioWeight: r.portfolioWeight, benchmarkWeight: r.benchmarkWeight }))} />
            <div className="scroll-x mt-4">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-left text-[var(--text-muted)] border-b border-[var(--border)]">
                    <th className="py-1.5 pr-3">Sector</th>
                    <th className="py-1.5 pr-3 text-right">Port. wt</th>
                    <th className="py-1.5 pr-3 text-right">Bench. wt</th>
                    <th className="py-1.5 pr-3 text-right">Port. ret</th>
                    <th className="py-1.5 pr-3 text-right">Bench. ret</th>
                    <th className="py-1.5 pr-3 text-right">Allocation</th>
                    <th className="py-1.5 text-right">Selection</th>
                  </tr>
                </thead>
                <tbody>
                  {attribution.rows.map((r) => (
                    <tr key={r.sector} className="border-b border-[var(--border)] last:border-0">
                      <td className="py-1.5 pr-3">{r.sector}</td>
                      <td className="py-1.5 pr-3 text-right tabular">{formatPercent(r.portfolioWeight, 1)}</td>
                      <td className="py-1.5 pr-3 text-right tabular">{formatPercent(r.benchmarkWeight, 1)}</td>
                      <td className={`py-1.5 pr-3 text-right tabular ${signClass(r.portfolioReturn)}`}>{formatPercent(r.portfolioReturn, 1)}</td>
                      <td className={`py-1.5 pr-3 text-right tabular ${signClass(r.benchmarkReturn)}`}>{formatPercent(r.benchmarkReturn, 1)}</td>
                      <td className={`py-1.5 pr-3 text-right tabular ${signClass(r.allocationEffect)}`}>{formatPercent(r.allocationEffect, 2)}</td>
                      <td className={`py-1.5 text-right tabular ${signClass(r.selectionEffect)}`}>{formatPercent(r.selectionEffect, 2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="card p-4">
            <h2 className="text-sm font-medium text-[var(--text-secondary)] mb-3">Holdings correlation matrix</h2>
            {correlation.tickers.length >= 2 ? (
              <CorrelationHeatmapGrid
                tickers={correlation.tickers}
                get={(a, b) => {
                  const i = corrIndex.get(a);
                  const j = corrIndex.get(b);
                  if (i === undefined || j === undefined) return 0;
                  return correlation.matrix[i][j];
                }}
              />
            ) : (
              <p className="text-sm text-[var(--text-muted)]">Add at least two holdings to see pairwise correlation.</p>
            )}
          </div>
        </>
      )}
    </div>
  );
}
