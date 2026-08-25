import { describe, expect, it } from "vitest";
import { hashSeed, mulberry32, seededRandom, randNormal } from "@/lib/rng";

describe("rng", () => {
  it("hashSeed is deterministic for the same string", () => {
    expect(hashSeed("AAPL")).toBe(hashSeed("AAPL"));
  });

  it("hashSeed differs across distinct strings (no trivial collisions in this set)", () => {
    const seeds = ["AAPL", "MSFT", "NVDA", "GOOGL", "AMZN"].map(hashSeed);
    expect(new Set(seeds).size).toBe(seeds.length);
  });

  it("mulberry32 produces values in [0, 1)", () => {
    const rand = mulberry32(hashSeed("TEST"));
    for (let i = 0; i < 1000; i++) {
      const v = rand();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it("seededRandom is fully reproducible for a given seed string", () => {
    const a = seededRandom("AAPL");
    const b = seededRandom("AAPL");
    const seqA = Array.from({ length: 20 }, () => a());
    const seqB = Array.from({ length: 20 }, () => b());
    expect(seqA).toEqual(seqB);
  });

  it("seededRandom differs across distinct seeds", () => {
    const a = seededRandom("AAPL")();
    const b = seededRandom("MSFT")();
    expect(a).not.toBe(b);
  });

  it("randNormal is centered near the requested mean over a large sample", () => {
    const rand = seededRandom("normal-test");
    const n = 20_000;
    let sum = 0;
    for (let i = 0; i < n; i++) sum += randNormal(rand, 5, 2);
    expect(sum / n).toBeGreaterThan(4.8);
    expect(sum / n).toBeLessThan(5.2);
  });
});
