export default function StatTile({
  label,
  value,
  sub,
  subClassName,
}: {
  label: string;
  value: string;
  sub?: string;
  subClassName?: string;
}) {
  return (
    <div className="card p-4">
      <div className="text-xs font-medium text-[var(--text-muted)] uppercase tracking-wide">{label}</div>
      <div className="mt-1.5 text-2xl font-semibold tabular text-[var(--text-primary)]">{value}</div>
      {sub && <div className={`mt-1 text-xs tabular ${subClassName ?? "text-[var(--text-secondary)]"}`}>{sub}</div>}
    </div>
  );
}
