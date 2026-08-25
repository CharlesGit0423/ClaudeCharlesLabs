import { getConstituents, DATASET_ASOF } from "@/lib/data/generate";
import { computeContributions, computeSectorStats, nextRebalanceDates } from "@/lib/calc";
import { daysUntil, formatDate } from "@/lib/format";
import { buildDigestHtml, type DigestData } from "@/lib/digest";
import DigestDownloadButton from "@/components/DigestDownloadButton";

export const metadata = { title: "Weekly Digest | S&P 500 Analyst" };

export default function DigestPage() {
  const universe = getConstituents();
  const contributions = computeContributions(universe, "1W");
  const sectorStats = computeSectorStats(universe, "1W");
  const indexChangePercent = contributions.reduce((s, r) => s + r.contribution, 0) * 100;

  const topGainers = [...contributions].sort((a, b) => b.company.changePercent - a.company.changePercent).slice(0, 5);
  const topLosers = [...contributions].sort((a, b) => a.company.changePercent - b.company.changePercent).slice(0, 5);

  const membershipChanges = universe
    .filter((c) => daysUntil(c.additionDate, DATASET_ASOF) >= -7)
    .map((c) => ({ ticker: c.ticker, name: c.name, date: formatDate(c.additionDate) }));

  const earningsThisWeek = universe
    .filter((c) => {
      const d = daysUntil(c.nextEarningsDate, DATASET_ASOF);
      return d >= 0 && d <= 7;
    })
    .sort((a, b) => a.nextEarningsDate.localeCompare(b.nextEarningsDate))
    .map((c) => ({ ticker: c.ticker, name: c.name, date: formatDate(c.nextEarningsDate) }));

  const nextEvent = nextRebalanceDates(DATASET_ASOF)[0];

  const digestData: DigestData = {
    weekOf: formatDate(DATASET_ASOF.toISOString().slice(0, 10)),
    indexChangePercent,
    topGainers: topGainers.map((r) => ({ ticker: r.company.ticker, name: r.company.name, changePercent: r.company.changePercent })),
    topLosers: topLosers.map((r) => ({ ticker: r.company.ticker, name: r.company.name, changePercent: r.company.changePercent })),
    sectorPerformance: sectorStats.map((s) => ({ sector: s.sector, returnPercent: s.capWeightedReturn * 100 })),
    membershipChanges,
    earningsThisWeek,
    nextRebalanceAnnouncement: nextEvent ? formatDate(nextEvent.announcementDate.toISOString().slice(0, 10)) : "TBD",
    nextRebalanceEffective: nextEvent ? formatDate(nextEvent.effectiveDate.toISOString().slice(0, 10)) : "TBD",
  };

  const html = buildDigestHtml(digestData);

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-xl font-semibold">Weekly Digest — S&amp;P 500 Pulse</h1>
          <p className="text-sm text-[var(--text-secondary)]">
            An auto-generated weekly summary of biggest movers, sector performance and index membership changes.
          </p>
        </div>
        <DigestDownloadButton html={html} filename="sp500-pulse-digest.html" />
      </div>

      <div className="card p-2">
        <iframe title="S&P 500 Pulse digest preview" srcDoc={html} className="w-full h-[900px] rounded-lg border-0" sandbox="" />
      </div>
    </div>
  );
}
