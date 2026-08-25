import { seededRandom, randNormal } from "@/lib/rng";
import { COMPANY_SEEDS, SHADOW_CANDIDATE_SEEDS, type CompanySeed, type Sector } from "@/lib/data/companies";

export const TRADING_DAYS = 252;

/** Fixed "today" for the dataset so server/client renders agree and the demo is stable. */
export const DATASET_ASOF = new Date("2026-08-25T00:00:00Z");

export interface PricePoint {
  date: string; // ISO date
  close: number;
  volume: number;
}

export interface Company {
  ticker: string;
  name: string;
  sector: Sector;
  subIndustry: string;
  tier: 1 | 2 | 3 | 4;

  price: number;
  previousClose: number;
  changePercent: number;
  sharesOutstandingB: number; // billions of shares
  floatPercent: number;
  marketCap: number; // USD
  floatAdjMarketCap: number; // USD

  history: PricePoint[]; // 252 trading days, oldest -> newest
  sma50: number;
  sma200: number;
  rsi14: number;
  avgVolume20: number;
  latestVolume: number;
  aboveSma200: boolean;
  goldenCross: boolean; // sma50 crossed above sma200 in the last 10 sessions
  deathCross: boolean;

  peRatio: number;
  psRatio: number;
  priceToFcf: number;
  roe: number;
  debtToEquity: number;
  netMargin: number;
  epsTTM: number;
  revenueTTM: number;
  freeCashFlowTTM: number;
  epsGrowthYoY: number;
  earningsConsistency: number; // 0-1, higher = more consistent

  dividendYield: number;
  payoutRatio: number;
  isDividendAristocrat: boolean;

  nextEarningsDate: string; // ISO date
  lastEpsSurprisePercent: number;

  additionDate: string; // ISO date, when added to the index (synthetic)
  isCandidate?: boolean; // true for shadow-list-only tickers not in the live index
}

const SECTOR_PROFILE: Record<Sector, { vol: number; drift: number; pe: [number, number]; ps: [number, number]; pfcf: [number, number]; roe: [number, number]; de: [number, number]; margin: [number, number]; divYield: [number, number]; divLikelihood: number }> = {
  "Information Technology": { vol: 0.32, drift: 0.22, pe: [24, 48], ps: [6, 16], pfcf: [20, 45], roe: [0.18, 0.45], de: [0.1, 0.7], margin: [0.18, 0.36], divYield: [0, 0.012], divLikelihood: 0.4 },
  "Health Care": { vol: 0.21, drift: 0.09, pe: [14, 30], ps: [2, 6], pfcf: [14, 28], roe: [0.12, 0.32], de: [0.3, 1.2], margin: [0.09, 0.24], divYield: [0.005, 0.03], divLikelihood: 0.75 },
  Financials: { vol: 0.24, drift: 0.11, pe: [9, 18], ps: [2, 7], pfcf: [8, 18], roe: [0.1, 0.22], de: [1.2, 3.2], margin: [0.15, 0.32], divYield: [0.012, 0.032], divLikelihood: 0.85 },
  "Consumer Discretionary": { vol: 0.33, drift: 0.16, pe: [15, 34], ps: [1, 5], pfcf: [16, 35], roe: [0.14, 0.35], de: [0.4, 1.6], margin: [0.04, 0.15], divYield: [0, 0.018], divLikelihood: 0.45 },
  "Communication Services": { vol: 0.29, drift: 0.14, pe: [12, 28], ps: [2, 8], pfcf: [12, 26], roe: [0.08, 0.3], de: [0.7, 2.2], margin: [-0.02, 0.28], divYield: [0, 0.045], divLikelihood: 0.5 },
  Industrials: { vol: 0.24, drift: 0.1, pe: [15, 26], ps: [1.2, 4], pfcf: [16, 28], roe: [0.15, 0.32], de: [0.5, 1.6], margin: [0.07, 0.16], divYield: [0.008, 0.022], divLikelihood: 0.8 },
  "Consumer Staples": { vol: 0.16, drift: 0.06, pe: [17, 25], ps: [1, 3], pfcf: [17, 26], roe: [0.18, 0.4], de: [0.5, 1.6], margin: [0.06, 0.16], divYield: [0.02, 0.035], divLikelihood: 0.9 },
  Energy: { vol: 0.28, drift: 0.05, pe: [7, 14], ps: [0.8, 2], pfcf: [7, 15], roe: [0.09, 0.25], de: [0.2, 0.9], margin: [0.05, 0.16], divYield: [0.03, 0.05], divLikelihood: 0.85 },
  Utilities: { vol: 0.17, drift: 0.05, pe: [15, 21], ps: [1.5, 3.5], pfcf: [13, 22], roe: [0.08, 0.14], de: [1.2, 2.4], margin: [0.08, 0.16], divYield: [0.03, 0.045], divLikelihood: 0.95 },
  "Real Estate": { vol: 0.2, drift: 0.06, pe: [15, 38], ps: [4, 12], pfcf: [16, 30], roe: [0.05, 0.14], de: [1.0, 2.2], margin: [0.25, 0.45], divYield: [0.028, 0.05], divLikelihood: 0.95 },
  Materials: { vol: 0.25, drift: 0.07, pe: [11, 22], ps: [1, 3], pfcf: [12, 24], roe: [0.08, 0.22], de: [0.3, 1.2], margin: [0.06, 0.18], divYield: [0.012, 0.028], divLikelihood: 0.75 },
};

const TIER_PRICE_RANGE: Record<number, [number, number]> = { 1: [110, 720], 2: [55, 480], 3: [25, 350], 4: [10, 260] };
const TIER_SHARES_RANGE: Record<number, [number, number]> = { 1: [2.4, 15.5], 2: [0.35, 3.2], 3: [0.15, 1.1], 4: [0.05, 0.55] };
const TIER_VOLUME_RANGE: Record<number, [number, number]> = { 1: [22_000_000, 90_000_000], 2: [5_000_000, 22_000_000], 3: [1_200_000, 6_000_000], 4: [300_000, 2_200_000] };

function lerp(a: number, b: number, t: number) {
  return a + (b - a) * t;
}

function buildTradingDates(asOf: Date, count: number): string[] {
  const dates: string[] = [];
  const d = new Date(asOf);
  while (dates.length < count) {
    const day = d.getUTCDay();
    if (day !== 0 && day !== 6) dates.unshift(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() - 1);
  }
  return dates;
}

function sma(values: number[], period: number, endIndexExclusive: number): number {
  const start = Math.max(0, endIndexExclusive - period);
  const slice = values.slice(start, endIndexExclusive);
  return slice.reduce((a, b) => a + b, 0) / slice.length;
}

function rsi(values: number[], period = 14): number {
  const slice = values.slice(-period - 1);
  let gains = 0;
  let losses = 0;
  for (let i = 1; i < slice.length; i++) {
    const diff = slice[i] - slice[i - 1];
    if (diff >= 0) gains += diff;
    else losses -= diff;
  }
  const avgGain = gains / period;
  const avgLoss = losses / period;
  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

function buildCompany(seed: CompanySeed, isCandidate: boolean): Company {
  const rand = seededRandom(seed.ticker);
  const profile = SECTOR_PROFILE[seed.sector];
  const dates = buildTradingDates(DATASET_ASOF, TRADING_DAYS);

  const [pLo, pHi] = TIER_PRICE_RANGE[seed.tier];
  const startPrice = lerp(pLo, pHi, rand()) * lerp(0.8, 1.05, rand());

  const dailyVol = profile.vol / Math.sqrt(252);
  const dailyDrift = profile.drift / 252 - 0.5 * dailyVol * dailyVol;

  const [volLo, volHi] = TIER_VOLUME_RANGE[seed.tier];
  const baseVolume = lerp(volLo, volHi, rand());

  const closes: number[] = [startPrice];
  const volumes: number[] = [];
  for (let i = 1; i < TRADING_DAYS; i++) {
    const z = randNormal(rand, dailyDrift, dailyVol);
    const next = Math.max(1, closes[i - 1] * (1 + z));
    closes.push(next);
    const volMultiplier = 1 + Math.min(3, Math.abs(z) * 18) + (rand() - 0.5) * 0.4;
    volumes.push(Math.max(50_000, Math.round(baseVolume * volMultiplier)));
  }
  volumes.push(Math.max(50_000, Math.round(baseVolume * (1 + (rand() - 0.5) * 0.4))));

  const history: PricePoint[] = dates.map((date, i) => ({ date, close: Math.round(closes[i] * 100) / 100, volume: volumes[i] }));

  const price = history[history.length - 1].close;
  const previousClose = history[history.length - 2].close;
  const changePercent = ((price - previousClose) / previousClose) * 100;

  const closeSeries = history.map((h) => h.close);
  const sma50 = sma(closeSeries, 50, closeSeries.length);
  const sma200 = sma(closeSeries, 200, closeSeries.length);
  const sma50Prev = sma(closeSeries, 50, closeSeries.length - 10);
  const sma200Prev = sma(closeSeries, 200, closeSeries.length - 10);
  const rsi14 = rsi(closeSeries, 14);
  const avgVolume20 = Math.round(volumes.slice(-20).reduce((a, b) => a + b, 0) / 20);
  const latestVolume = volumes[volumes.length - 1];

  const [sLo, sHi] = TIER_SHARES_RANGE[seed.tier];
  const sharesOutstandingB = lerp(sLo, sHi, rand());
  const floatPercent = lerp(0.84, 0.995, rand());
  const marketCap = price * sharesOutstandingB * 1e9;
  const floatAdjMarketCap = marketCap * floatPercent;

  const peRatio = lerp(profile.pe[0], profile.pe[1], rand());
  const psRatio = lerp(profile.ps[0], profile.ps[1], rand());
  const priceToFcf = lerp(profile.pfcf[0], profile.pfcf[1], rand());
  const roe = lerp(profile.roe[0], profile.roe[1], rand());
  const debtToEquity = lerp(profile.de[0], profile.de[1], rand());
  const netMargin = lerp(profile.margin[0], profile.margin[1], rand());
  const epsTTM = price / peRatio;
  const revenueTTM = marketCap / psRatio;
  const freeCashFlowTTM = marketCap / priceToFcf;
  const epsGrowthYoY = randNormal(rand, profile.drift * 0.6, 0.14) * 100;
  const earningsConsistency = Math.min(1, Math.max(0, 1 - Math.abs(randNormal(rand, 0, 0.28))));

  const pays = rand() < profile.divLikelihood;
  const dividendYield = pays ? lerp(profile.divYield[0], profile.divYield[1], rand()) : 0;
  const payoutRatio = pays ? Math.min(0.95, Math.max(0.05, (dividendYield * price) / Math.max(0.01, epsTTM))) : 0;
  const isDividendAristocrat = pays && dividendYield > 0 && rand() < (profile.divLikelihood > 0.8 ? 0.32 : 0.1) && payoutRatio < 0.85;

  const earningsOffsetDays = Math.floor(rand() * 90) + 1;
  const nextEarningsDate = new Date(DATASET_ASOF);
  nextEarningsDate.setUTCDate(nextEarningsDate.getUTCDate() + earningsOffsetDays);
  const lastEpsSurprisePercent = Math.max(-22, Math.min(28, randNormal(rand, 2.2, 6)));

  const additionDaysAgo = isCandidate ? 0 : Math.floor(rand() * 365 * 18) + 30;
  const additionDate = new Date(DATASET_ASOF);
  additionDate.setUTCDate(additionDate.getUTCDate() - additionDaysAgo);

  return {
    ticker: seed.ticker,
    name: seed.name,
    sector: seed.sector,
    subIndustry: seed.subIndustry,
    tier: seed.tier,
    price: Math.round(price * 100) / 100,
    previousClose,
    changePercent,
    sharesOutstandingB,
    floatPercent,
    marketCap,
    floatAdjMarketCap,
    history,
    sma50,
    sma200,
    rsi14,
    avgVolume20,
    latestVolume,
    aboveSma200: price > sma200,
    goldenCross: sma50Prev <= sma200Prev && sma50 > sma200,
    deathCross: sma50Prev >= sma200Prev && sma50 < sma200,
    peRatio,
    psRatio,
    priceToFcf,
    roe,
    debtToEquity,
    netMargin,
    epsTTM,
    revenueTTM,
    freeCashFlowTTM,
    epsGrowthYoY,
    earningsConsistency,
    dividendYield,
    payoutRatio,
    isDividendAristocrat,
    nextEarningsDate: nextEarningsDate.toISOString().slice(0, 10),
    lastEpsSurprisePercent,
    additionDate: additionDate.toISOString().slice(0, 10),
    isCandidate,
  };
}

let _constituents: Company[] | null = null;
let _candidates: Company[] | null = null;

export function getConstituents(): Company[] {
  if (!_constituents) {
    _constituents = COMPANY_SEEDS.map((s) => buildCompany(s, false));
  }
  return _constituents;
}

export function getShadowCandidates(): Company[] {
  if (!_candidates) {
    _candidates = SHADOW_CANDIDATE_SEEDS.map((s) => buildCompany(s, true)).filter(
      (c) => c.marketCap >= 18e9 && c.epsTTM > 0
    );
  }
  return _candidates;
}
