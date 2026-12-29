export default function SectorBadge({ sector }: { sector: string }) {
  return (
    <span className="inline-flex items-center rounded-full border border-[var(--border)] bg-[var(--surface-2)] px-2 py-0.5 text-xs text-[var(--text-secondary)] whitespace-nowrap">
      {sector}
    </span>
  );
}

export function SignalBadge({ tone, children }: { tone: "good" | "warning" | "critical" | "neutral"; children: React.ReactNode }) {
  const toneMap: Record<string, string> = {
    good: "text-[var(--status-good)] border-[var(--status-good)]/40 bg-[var(--status-good)]/10",
    warning: "text-[var(--status-warning)] border-[var(--status-warning)]/50 bg-[var(--status-warning)]/10",
    critical: "text-[var(--status-critical)] border-[var(--status-critical)]/40 bg-[var(--status-critical)]/10",
    neutral: "text-[var(--text-secondary)] border-[var(--border)] bg-[var(--surface-2)]",
  };
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs whitespace-nowrap ${toneMap[tone]}`}>
      {children}
    </span>
  );
}
