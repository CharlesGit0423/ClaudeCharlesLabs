import { describe, expect, it } from "vitest";
import { getConstituents } from "@/lib/data/generate";
import {
  aggregateBySector,
  brinsonAttribution,
  buildCorrelationMatrix,
  computeBetaAlpha,
  computeContributions,
  computeIndexSeries,
  computeSectorStats,
  computeWeights,
  dailyReturns,
  nextRebalanceDates,
  pastRebalanceDates,
  periodReturn,
  qualityScore,
  rollingSma,
  topNConcentration,
  type TickerFlow,
} from "@/lib/calc";
import type { Sector } from "@/lib/data/companies";

const universe = getConstituents();

describe("computeWeights", () => {
  const weighted = computeWeights(universe);

  it("returns one entry per company, weights summing to 1", () => {
    expect(weighted.length).toBe(universe.length);
    const total = weighted.reduce((s, w) => s + w.weight, 0);
    expect(total).toBeCloseTo(1, 9);
  });

  it("sorts descending by weight", () => {
    for (let i = 1; i < weighted.length; i++) {
      expect(weighted[i - 1].weight).toBeGreaterThanOrEqual(weighted[i].weight);
    }
  });

  it("gives every weight a positive value", () => {
    for (const w of weighted) expect(w.weight).toBeGreaterThan(0);
  });
});

describe("topNConcentration", () => {
  it("is non-decreasing as N grows and approaches 1 for the full universe", () => {
    const top10 = topNConcentration(universe, 10);
    const top25 = topNConcentration(universe, 25);
    const top50 = topNConcentration(universe, 50);
    const all = topNConcentration(universe, universe.length);
    expect(top25).toBeGreaterThanOrEqual(top10);
    expect(top50).toBeGreaterThanOrEqual(top25);
    expect(all).toBeCloseTo(1, 9);
  });
});

describe("computeContributions", () => {
  it("computes contribution as exactly weight * return for every row", () => {
    const rows = computeContributions(universe, "1M");
    for (const r of rows) {
      expect(r.contribution).toBeCloseTo(r.weight * r.return, 12);
    }
  });

  it("sorts descending by contribution", () => {
    const rows = computeContributions(universe, "1M");
    for (let i = 1; i < rows.length; i++) {
      expect(rows[i - 1].contribution).toBeGreaterThanOrEqual(rows[i].contribution);
    }
  });
});

describe("computeSectorStats", () => {
  const stats = computeSectorStats(universe, "1M");

  it("covers every GICS sector present in the universe with weights summing to 1", () => {
    const sectorsInUniverse = new Set(universe.map((c) => c.sector));
    expect(new Set(stats.map((s) => s.sector))).toEqual(sectorsInUniverse);
    expect(stats.reduce((s, r) => s + r.weight, 0)).toBeCloseTo(1, 9);
  });

  it("member counts sum to the full universe size", () => {
    expect(stats.reduce((s, r) => s + r.memberCount, 0)).toBe(universe.length);
  });
});

describe("computeIndexSeries", () => {
  const series = computeIndexSeries(universe);

  it("rebases both series to 100 on the first day", () => {
    expect(series[0].capWeighted).toBeCloseTo(100, 6);
    expect(series[0].equalWeighted).toBeCloseTo(100, 6);
  });

  it("has one point per trading day and increasing dates", () => {
    expect(series.length).toBe(universe[0].history.length);
    for (let i = 1; i < series.length; i++) {
      expect(series[i].date >= series[i - 1].date).toBe(true);
    }
  });
});

describe("qualityScore", () => {
  it("stays within [0, 100] for every constituent", () => {
    for (const c of universe) {
      const score = qualityScore(c);
      expect(score).toBeGreaterThanOrEqual(0);
      expect(score).toBeLessThanOrEqual(100);
    }
  });
});

describe("rollingSma", () => {
  it("matches a manual average and is null before the window fills", () => {
    const closes = [1, 2, 3, 4, 5, 6];
    const sma3 = rollingSma(closes, 3);
    expect(sma3).toEqual([null, null, 2, 3, 4, 5]);
  });
});

describe("dailyReturns / periodReturn", () => {
  const company = universe[0];

  it("dailyReturns has one fewer point than the price history", () => {
    expect(dailyReturns(company).length).toBe(company.history.length - 1);
  });

  it("1D periodReturn matches the last two closes directly", () => {
    const closes = company.history.map((h) => h.close);
    const expected = (closes[closes.length - 1] - closes[closes.length - 2]) / closes[closes.length - 2];
    expect(periodReturn(company, "1D")).toBeCloseTo(expected, 12);
  });
});

describe("computeBetaAlpha", () => {
  it("gives beta=1, alpha=0, R²=1 when portfolio returns equal the benchmark", () => {
    const returns = dailyReturns(universe[0]);
    const result = computeBetaAlpha(returns, returns);
    expect(result.beta).toBeCloseTo(1, 6);
    expect(result.alphaAnnualizedPercent).toBeCloseTo(0, 4);
    expect(result.rSquared).toBeCloseTo(1, 6);
  });

  it("gives beta=0 against a constant (zero-variance) benchmark", () => {
    const flat = new Array(50).fill(0);
    const varying = Array.from({ length: 50 }, (_, i) => (i % 2 === 0 ? 0.01 : -0.01));
    const result = computeBetaAlpha(varying, flat);
    expect(result.beta).toBe(0);
  });
});

describe("buildCorrelationMatrix", () => {
  it("has a diagonal of 1 and is symmetric", () => {
    const tickers = universe.slice(0, 8).map((c) => c.ticker);
    const returns = universe.slice(0, 8).map(dailyReturns);
    const { matrix } = buildCorrelationMatrix(tickers, returns);
    for (let i = 0; i < matrix.length; i++) {
      expect(matrix[i][i]).toBeCloseTo(1, 9);
      for (let j = 0; j < matrix.length; j++) {
        expect(matrix[i][j]).toBeCloseTo(matrix[j][i], 9);
        expect(matrix[i][j]).toBeGreaterThanOrEqual(-1.0001);
        expect(matrix[i][j]).toBeLessThanOrEqual(1.0001);
      }
    }
  });
});

describe("aggregateBySector / brinsonAttribution", () => {
  it("produces ~zero allocation and selection effect when the portfolio equals the benchmark", () => {
    const weighted = computeWeights(universe);
    const rows: TickerFlow[] = weighted.map((w) => ({
      ticker: w.company.ticker,
      sector: w.company.sector,
      weight: w.weight,
      return: periodReturn(w.company, "1M"),
    }));
    const bySector = aggregateBySector(rows);
    const result = brinsonAttribution(bySector, bySector);
    expect(result.totalAllocation).toBeCloseTo(0, 9);
    expect(result.totalSelection).toBeCloseTo(0, 9);
  });

  it("attributes all outperformance to selection when sector weights match but returns differ", () => {
    const benchmark = [
      { sector: "Information Technology" as Sector, weight: 0.6, return: 0.05 },
      { sector: "Financials" as Sector, weight: 0.4, return: 0.02 },
    ];
    const portfolio = [
      { sector: "Information Technology" as Sector, weight: 0.6, return: 0.08 },
      { sector: "Financials" as Sector, weight: 0.4, return: 0.02 },
    ];
    const result = brinsonAttribution(portfolio, benchmark);
    expect(result.totalAllocation).toBeCloseTo(0, 9);
    expect(result.totalSelection).toBeCloseTo(0.6 * (0.08 - 0.05), 9);
  });
});

describe("rebalance calendar", () => {
  it("always announces on a Friday and effective is a later Friday in the same month", () => {
    const events = nextRebalanceDates(new Date("2026-01-01T00:00:00Z"));
    for (const e of events) {
      expect(e.announcementDate.getUTCDay()).toBe(5);
      expect(e.effectiveDate.getUTCDay()).toBe(5);
      expect(e.effectiveDate.getTime()).toBeGreaterThan(e.announcementDate.getTime());
      expect(e.effectiveDate.getUTCMonth()).toBe(e.announcementDate.getUTCMonth());
    }
  });

  it("only returns events on/after the reference date", () => {
    const from = new Date("2026-08-25T00:00:00Z");
    for (const e of nextRebalanceDates(from)) {
      expect(e.effectiveDate.getTime()).toBeGreaterThanOrEqual(from.getTime());
    }
  });

  it("pastRebalanceDates only returns events strictly before the reference date", () => {
    const from = new Date("2026-08-25T00:00:00Z");
    const past = pastRebalanceDates(from, 4);
    expect(past.length).toBe(4);
    for (const e of past) {
      expect(e.effectiveDate.getTime()).toBeLessThan(from.getTime());
    }
  });
});
