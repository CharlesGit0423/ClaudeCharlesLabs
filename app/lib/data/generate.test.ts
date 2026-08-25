import { describe, expect, it } from "vitest";
import { getConstituents, getShadowCandidates, TRADING_DAYS } from "@/lib/data/generate";

describe("getConstituents", () => {
  const universe = getConstituents();

  it("is deterministic across calls (seeded generation, memoized)", () => {
    expect(getConstituents()).toBe(universe);
  });

  it("has no duplicate tickers", () => {
    const tickers = universe.map((c) => c.ticker);
    expect(new Set(tickers).size).toBe(tickers.length);
  });

  it("gives every company a full trading-day price history with finite, positive closes", () => {
    for (const c of universe) {
      expect(c.history.length).toBe(TRADING_DAYS);
      for (const point of c.history) {
        expect(Number.isFinite(point.close)).toBe(true);
        expect(point.close).toBeGreaterThan(0);
        expect(point.volume).toBeGreaterThan(0);
      }
    }
  });

  it("keeps RSI within [0, 100] for every constituent", () => {
    for (const c of universe) {
      expect(c.rsi14).toBeGreaterThanOrEqual(0);
      expect(c.rsi14).toBeLessThanOrEqual(100);
    }
  });

  it("keeps float-adjusted market cap within (0, market cap]", () => {
    for (const c of universe) {
      expect(c.floatAdjMarketCap).toBeGreaterThan(0);
      expect(c.floatAdjMarketCap).toBeLessThanOrEqual(c.marketCap);
    }
  });

  it("derives price as the last close in history", () => {
    for (const c of universe) {
      expect(c.price).toBe(c.history[c.history.length - 1].close);
    }
  });

  it("only flags dividend aristocrats among dividend payers with a sane payout ratio", () => {
    for (const c of universe) {
      if (c.isDividendAristocrat) {
        expect(c.dividendYield).toBeGreaterThan(0);
        expect(c.payoutRatio).toBeLessThan(0.85);
      }
    }
  });
});

describe("getShadowCandidates", () => {
  it("only includes candidates meeting the $18B cap and positive-EPS screen", () => {
    for (const c of getShadowCandidates()) {
      expect(c.marketCap).toBeGreaterThanOrEqual(18e9);
      expect(c.epsTTM).toBeGreaterThan(0);
    }
  });

  it("does not overlap with the active constituent list", () => {
    const activeTickers = new Set(getConstituents().map((c) => c.ticker));
    for (const c of getShadowCandidates()) {
      expect(activeTickers.has(c.ticker)).toBe(false);
    }
  });
});
