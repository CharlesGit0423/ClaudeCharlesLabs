import type { Company } from "@/lib/data/generate";
import type { Sector } from "@/lib/data/companies";

export type ReturnPeriod = "1D" | "1W" | "1M" | "3M" | "6M" | "1Y";

const PERIOD_DAYS: Record<ReturnPeriod, number> = { "1D": 1, "1W": 5, "1M": 21, "3M": 63, "6M": 126, "1Y": 251 };

export function priceAt(company: Company, daysAgo: number): number {
  const idx = Math.max(0, company.history.length - 1 - daysAgo);
  return company.history[idx].close;
}

export function periodReturn(company: Company, period: ReturnPeriod): number {
  const start = priceAt(company, PERIOD_DAYS[period]);
  const end = company.price;
  return (end - start) / start;
}

export interface WeightedCompany {
  company: Company;
  weight: number; // fraction of total float-adjusted market cap, 0-1
}

export function computeWeights(companies: Company[]): WeightedCompany[] {
  const total = companies.reduce((sum, c) => sum + c.floatAdjMarketCap, 0);
  return companies
    .map((company) => ({ company, weight: company.floatAdjMarketCap / total }))
    .sort((a, b) => b.weight - a.weight);
}

export interface ContributionRow {
  company: Company;
  weight: number;
  return: number; // fractional
  contribution: number; // weight * return, in index-points-equivalent (fractional)
}

export function computeContributions(companies: Company[], period: ReturnPeriod): ContributionRow[] {
  const weighted = computeWeights(companies);
  return weighted
    .map(({ company, weight }) => {
      const ret = periodReturn(company, period);
      return { company, weight, return: ret, contribution: weight * ret };
    })
    .sort((a, b) => b.contribution - a.contribution);
}

export function topNConcentration(companies: Company[], n: number): number {
  const weighted = computeWeights(companies);
  return weighted.slice(0, n).reduce((sum, w) => sum + w.weight, 0);
}

export interface IndexSeriesPoint {
  date: string;
  capWeighted: number;
  equalWeighted: number;
}

/** Cap-weighted and equal-weighted index levels, both rebased to 100 at the first date. */
export function computeIndexSeries(companies: Company[]): IndexSeriesPoint[] {
  const days = companies[0]?.history.length ?? 0;
  const floatShares = companies.map((c) => c.sharesOutstandingB * c.floatPercent);
  const baseCapValue = companies.reduce((sum, c, i) => sum + c.history[0].close * floatShares[i], 0);
  const basePrices = companies.map((c) => c.history[0].close);

  const points: IndexSeriesPoint[] = [];
  for (let t = 0; t < days; t++) {
    let capValue = 0;
    let equalSum = 0;
    for (let i = 0; i < companies.length; i++) {
      const close = companies[i].history[t].close;
      capValue += close * floatShares[i];
      equalSum += close / basePrices[i];
    }
    points.push({
      date: companies[0].history[t].date,
      capWeighted: (capValue / baseCapValue) * 100,
      equalWeighted: (equalSum / companies.length) * 100,
    });
  }
  return points;
}

export interface SectorStats {
  sector: Sector;
  weight: number;
  avgReturn: number; // simple average stock return in the sector (equal-weight proxy)
  capWeightedReturn: number;
  memberCount: number;
}

export function computeSectorStats(companies: Company[], period: ReturnPeriod): SectorStats[] {
  const weighted = computeWeights(companies);
  const bySector = new Map<Sector, WeightedCompany[]>();
  for (const wc of weighted) {
    const arr = bySector.get(wc.company.sector) ?? [];
    arr.push(wc);
    bySector.set(wc.company.sector, arr);
  }
  const rows: SectorStats[] = [];
  for (const [sector, members] of bySector) {
    const sectorWeight = members.reduce((s, m) => s + m.weight, 0);
    const avgReturn = members.reduce((s, m) => s + periodReturn(m.company, period), 0) / members.length;
    const capWeightedReturn =
      members.reduce((s, m) => s + m.weight * periodReturn(m.company, period), 0) / sectorWeight;
    rows.push({ sector, weight: sectorWeight, avgReturn, capWeightedReturn, memberCount: members.length });
  }
  return rows.sort((a, b) => b.weight - a.weight);
}

/** Proprietary 0-100 quality score blending profitability, leverage, margin, consistency and growth. */
export function qualityScore(c: Company): number {
  const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
  const roeScore = clamp01(c.roe / 0.4);
  const leverageScore = clamp01(1 - c.debtToEquity / 3);
  const marginScore = clamp01((c.netMargin + 0.05) / 0.4);
  const consistencyScore = clamp01(c.earningsConsistency);
  const growthScore = clamp01((c.epsGrowthYoY + 10) / 50);
  const blend =
    roeScore * 0.25 + leverageScore * 0.2 + marginScore * 0.2 + consistencyScore * 0.2 + growthScore * 0.15;
  return Math.round(blend * 100);
}

/** Rolling simple moving average over a close-price series; null until `period` points are available. */
export function rollingSma(closes: number[], period: number): (number | null)[] {
  const out: (number | null)[] = [];
  let sum = 0;
  for (let i = 0; i < closes.length; i++) {
    sum += closes[i];
    if (i >= period) sum -= closes[i - period];
    out.push(i >= period - 1 ? sum / period : null);
  }
  return out;
}

export function dailyReturns(company: Company): number[] {
  const closes = company.history.map((h) => h.close);
  const rets: number[] = [];
  for (let i = 1; i < closes.length; i++) rets.push((closes[i] - closes[i - 1]) / closes[i - 1]);
  return rets;
}

function mean(xs: number[]): number {
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}

function pearsonCorrelation(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  const ma = mean(a.slice(-n));
  const mb = mean(b.slice(-n));
  let cov = 0;
  let va = 0;
  let vb = 0;
  for (let i = 0; i < n; i++) {
    const da = a[a.length - n + i] - ma;
    const db = b[b.length - n + i] - mb;
    cov += da * db;
    va += da * da;
    vb += db * db;
  }
  if (va === 0 || vb === 0) return 0;
  return cov / Math.sqrt(va * vb);
}

/** Generic correlation matrix builder — takes parallel arrays of daily returns, no Company dependency. */
export function buildCorrelationMatrix(tickers: string[], returnsByTicker: number[][]): { tickers: string[]; matrix: number[][] } {
  const matrix = tickers.map((_, i) => tickers.map((_, j) => (i === j ? 1 : pearsonCorrelation(returnsByTicker[i], returnsByTicker[j]))));
  return { tickers, matrix };
}

export function correlationMatrix(companies: Company[]): { tickers: string[]; matrix: number[][] } {
  return buildCorrelationMatrix(companies.map((c) => c.ticker), companies.map(dailyReturns));
}

export interface BetaAlphaResult {
  beta: number;
  alphaAnnualizedPercent: number;
  rSquared: number;
}

/** Beta/alpha of a return series (e.g. a portfolio) vs a benchmark return series, via OLS. */
export function computeBetaAlpha(portfolioReturns: number[], benchmarkReturns: number[]): BetaAlphaResult {
  const n = Math.min(portfolioReturns.length, benchmarkReturns.length);
  const p = portfolioReturns.slice(-n);
  const b = benchmarkReturns.slice(-n);
  const mp = mean(p);
  const mb = mean(b);
  let cov = 0;
  let varB = 0;
  let varP = 0;
  for (let i = 0; i < n; i++) {
    const dp = p[i] - mp;
    const db = b[i] - mb;
    cov += dp * db;
    varB += db * db;
    varP += dp * dp;
  }
  const beta = varB === 0 ? 0 : cov / varB;
  const dailyAlpha = mp - beta * mb;
  const alphaAnnualizedPercent = dailyAlpha * 252 * 100;
  const corr = varB === 0 || varP === 0 ? 0 : cov / Math.sqrt(varP * varB);
  return { beta, alphaAnnualizedPercent, rSquared: corr * corr };
}

export interface TickerFlow {
  ticker: string;
  sector: Sector;
  weight: number; // fraction, should sum to ~1 across holdings
  return: number; // fractional return over the attribution period
}

export interface SectorFlow {
  sector: Sector;
  weight: number;
  return: number; // weight-averaged return within the sector
}

/** Aggregates ticker-level weight/return rows up to one row per sector (weight-averaged return). */
export function aggregateBySector(rows: TickerFlow[]): SectorFlow[] {
  const bySector = new Map<Sector, TickerFlow[]>();
  for (const r of rows) {
    const arr = bySector.get(r.sector) ?? [];
    arr.push(r);
    bySector.set(r.sector, arr);
  }
  return Array.from(bySector.entries()).map(([sector, members]) => {
    const weight = members.reduce((s, m) => s + m.weight, 0);
    const ret = weight === 0 ? 0 : members.reduce((s, m) => s + m.weight * m.return, 0) / weight;
    return { sector, weight, return: ret };
  });
}

export interface AttributionRow {
  sector: Sector;
  portfolioWeight: number;
  benchmarkWeight: number;
  portfolioReturn: number;
  benchmarkReturn: number;
  allocationEffect: number;
  selectionEffect: number;
  totalEffect: number;
}

/**
 * Brinson-Fachler single-period sector attribution: allocation vs. security selection.
 * Pure function over pre-aggregated per-sector weight/return rows — no Company dependency,
 * so it runs identically on the server or in the browser.
 */
export function brinsonAttribution(
  portfolioBySector: SectorFlow[],
  benchmarkBySector: SectorFlow[]
): { rows: AttributionRow[]; totalAllocation: number; totalSelection: number; benchmarkTotalReturn: number; portfolioTotalReturn: number } {
  const benchmarkTotalReturn = benchmarkBySector.reduce((s, b) => s + b.weight * b.return, 0);
  const portByTicker = new Map(portfolioBySector.map((p) => [p.sector, p]));

  const rows: AttributionRow[] = [];
  let totalAllocation = 0;
  let totalSelection = 0;
  let portfolioTotalReturn = 0;

  for (const bench of benchmarkBySector) {
    const port = portByTicker.get(bench.sector);
    const portWeight = port?.weight ?? 0;
    const portReturn = port && portWeight > 0 ? port.return : bench.return;

    const allocationEffect = (portWeight - bench.weight) * (bench.return - benchmarkTotalReturn);
    const selectionEffect = bench.weight * (portReturn - bench.return);
    totalAllocation += allocationEffect;
    totalSelection += selectionEffect;
    portfolioTotalReturn += portWeight * portReturn;

    rows.push({
      sector: bench.sector,
      portfolioWeight: portWeight,
      benchmarkWeight: bench.weight,
      portfolioReturn: portReturn,
      benchmarkReturn: bench.return,
      allocationEffect,
      selectionEffect,
      totalEffect: allocationEffect + selectionEffect,
    });
  }

  return {
    rows: rows.sort((a, b) => b.benchmarkWeight - a.benchmarkWeight),
    totalAllocation,
    totalSelection,
    benchmarkTotalReturn,
    portfolioTotalReturn,
  };
}

export interface RebalanceEvent {
  announcementDate: Date;
  effectiveDate: Date;
  month: number;
}

function rebalanceCalendar(centerYear: number, yearsBack: number, yearsForward: number): RebalanceEvent[] {
  const rebalMonths = [2, 5, 8, 11]; // March, June, September, December (0-indexed)
  const events: RebalanceEvent[] = [];
  for (let y = centerYear - yearsBack; y <= centerYear + yearsForward; y++) {
    for (const m of rebalMonths) {
      events.push({ announcementDate: secondFriday(y, m), effectiveDate: thirdFriday(y, m), month: m });
    }
  }
  return events.sort((a, b) => a.effectiveDate.getTime() - b.effectiveDate.getTime());
}

export function nextRebalanceDates(fromDate: Date): RebalanceEvent[] {
  return rebalanceCalendar(fromDate.getUTCFullYear(), 0, 1).filter((e) => e.effectiveDate >= fromDate);
}

export function pastRebalanceDates(fromDate: Date, count: number): RebalanceEvent[] {
  return rebalanceCalendar(fromDate.getUTCFullYear(), 1, 0)
    .filter((e) => e.effectiveDate < fromDate)
    .sort((a, b) => b.effectiveDate.getTime() - a.effectiveDate.getTime())
    .slice(0, count);
}

function secondFriday(year: number, month: number): Date {
  return nthWeekday(year, month, 5, 2);
}
function thirdFriday(year: number, month: number): Date {
  return nthWeekday(year, month, 5, 3);
}
function nthWeekday(year: number, month: number, weekday: number, n: number): Date {
  const d = new Date(Date.UTC(year, month, 1));
  let count = 0;
  while (true) {
    if (d.getUTCDay() === weekday) {
      count++;
      if (count === n) return new Date(d);
    }
    d.setUTCDate(d.getUTCDate() + 1);
  }
}
