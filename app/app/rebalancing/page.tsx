import { getConstituents, DATASET_ASOF } from "@/lib/data/generate";
import { nextRebalanceDates, pastRebalanceDates } from "@/lib/calc";
import { formatDate, daysUntil } from "@/lib/format";
import RebalanceAlertToggle from "@/components/RebalanceAlertToggle";

export const metadata = { title: "Rebalancing | S&P 500 Analyst" };

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export default function RebalancingPage() {
  const constituents = getConstituents();
  const upcoming = nextRebalanceDates(DATASET_ASOF);
  const past = pastRebalanceDates(DATASET_ASOF, 4);

  const recentlyAdded = constituents
    .filter((c) => daysUntil(c.additionDate, DATASET_ASOF) >= -150)
    .sort((a, b) => b.additionDate.localeCompare(a.additionDate));

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold">Rebalancing Calendar &amp; Alerts</h1>
        <p className="text-sm text-[var(--text-secondary)]">
          S&amp;P 500 reconstitution follows a fixed quarterly cadence: changes are announced the second Friday of
          March, June, September and December, and become effective after the close on the third Friday.
        </p>
      </div>

      <RebalanceAlertToggle />

      <div className="grid md:grid-cols-2 gap-4">
        <div className="card p-4">
          <h2 className="text-sm font-medium text-[var(--text-secondary)] mb-3">Upcoming rebalancing events</h2>
          <ul className="space-y-3">
            {upcoming.map((e) => {
              const daysToAnnounce = daysUntil(e.announcementDate.toISOString().slice(0, 10), DATASET_ASOF);
              const isNext = e === upcoming[0];
              return (
                <li key={e.effectiveDate.toISOString()} className={`rounded-lg border p-3 ${isNext ? "border-[var(--series-1)] bg-[var(--series-1)]/5" : "border-[var(--border)]"}`}>
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-sm">{MONTH_NAMES[e.month]} rebalance</span>
                    {isNext && <span className="text-xs rounded-full bg-[var(--series-1)] text-white px-2 py-0.5">Next up</span>}
                  </div>
                  <dl className="mt-2 grid grid-cols-2 gap-2 text-xs">
                    <div>
                      <dt className="text-[var(--text-muted)]">Announcement</dt>
                      <dd className="tabular">{formatDate(e.announcementDate.toISOString().slice(0, 10))}</dd>
                    </div>
                    <div>
                      <dt className="text-[var(--text-muted)]">Effective</dt>
                      <dd className="tabular">{formatDate(e.effectiveDate.toISOString().slice(0, 10))}</dd>
                    </div>
                  </dl>
                  {daysToAnnounce >= 0 && (
                    <div className="mt-2 text-xs text-[var(--text-secondary)]">{daysToAnnounce} days until announcement</div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>

        <div className="card p-4">
          <h2 className="text-sm font-medium text-[var(--text-secondary)] mb-3">Recent history</h2>
          <ul className="space-y-3">
            {past.map((e) => (
              <li key={e.effectiveDate.toISOString()} className="rounded-lg border border-[var(--border)] p-3">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-sm">{MONTH_NAMES[e.month]} rebalance</span>
                  <span className="text-xs rounded-full bg-[var(--surface-2)] px-2 py-0.5 text-[var(--text-muted)]">Completed</span>
                </div>
                <dl className="mt-2 grid grid-cols-2 gap-2 text-xs">
                  <div>
                    <dt className="text-[var(--text-muted)]">Announcement</dt>
                    <dd className="tabular">{formatDate(e.announcementDate.toISOString().slice(0, 10))}</dd>
                  </div>
                  <div>
                    <dt className="text-[var(--text-muted)]">Effective</dt>
                    <dd className="tabular">{formatDate(e.effectiveDate.toISOString().slice(0, 10))}</dd>
                  </div>
                </dl>
              </li>
            ))}
          </ul>
        </div>
      </div>

      <div className="card p-4">
        <h2 className="text-sm font-medium text-[var(--text-secondary)] mb-2">Illustrative membership changes</h2>
        <p className="text-xs text-[var(--text-secondary)] mb-3">
          Sample constituents flagged as recently added in this demo dataset (synthetic addition dates — see the{" "}
          <a href="/constituents" className="text-[var(--series-1)] hover:underline">
            Constituents
          </a>{" "}
          page for the full sync log).
        </p>
        {recentlyAdded.length === 0 ? (
          <p className="text-sm text-[var(--text-muted)]">No simulated additions in the trailing window.</p>
        ) : (
          <ul className="flex flex-wrap gap-2">
            {recentlyAdded.map((c) => (
              <li key={c.ticker} className="rounded-full border border-[var(--status-good)]/40 bg-[var(--status-good)]/10 px-2.5 py-1 text-xs text-[var(--status-good)]">
                + {c.ticker} · {formatDate(c.additionDate)}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
