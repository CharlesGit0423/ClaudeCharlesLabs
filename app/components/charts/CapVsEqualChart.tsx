"use client";

import { useState } from "react";
import { CartesianGrid, Legend, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useChartPalette } from "@/lib/theme-colors";
import { formatDateShort } from "@/lib/format";
import type { IndexSeriesPoint } from "@/lib/calc";

export default function CapVsEqualChart({ data }: { data: IndexSeriesPoint[] }) {
  const p = useChartPalette();
  const [mode, setMode] = useState<"level" | "spread">("level");

  const spreadData = data.map((d) => ({ date: d.date, spreadBps: (d.capWeighted - d.equalWeighted) * 100 }));

  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <div className="flex gap-1.5">
          <button
            onClick={() => setMode("level")}
            className={`rounded-md px-2.5 py-1 text-xs border transition-colors ${mode === "level" ? "bg-[var(--series-1)] text-white border-[var(--series-1)]" : "border-[var(--border)] text-[var(--text-secondary)] hover:bg-[var(--surface-2)]"}`}
          >
            Index level
          </button>
          <button
            onClick={() => setMode("spread")}
            className={`rounded-md px-2.5 py-1 text-xs border transition-colors ${mode === "spread" ? "bg-[var(--series-1)] text-white border-[var(--series-1)]" : "border-[var(--border)] text-[var(--text-secondary)] hover:bg-[var(--surface-2)]"}`}
          >
            Cap − equal spread
          </button>
        </div>
      </div>

      {mode === "level" ? (
        <ResponsiveContainer width="100%" height={320}>
          <LineChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
            <CartesianGrid stroke={p.gridline} vertical={false} />
            <XAxis dataKey="date" tickFormatter={formatDateShort} tick={{ fill: p.textMuted, fontSize: 11 }} axisLine={{ stroke: p.baseline }} tickLine={false} minTickGap={40} />
            <YAxis domain={["dataMin - 2", "dataMax + 2"]} tick={{ fill: p.textMuted, fontSize: 11 }} axisLine={false} tickLine={false} width={40} />
            <Tooltip
              contentStyle={{ background: p.surface, border: `1px solid ${p.gridline}`, borderRadius: 8, fontSize: 12 }}
              labelFormatter={(v) => formatDateShort(String(v))}
              formatter={(value, name) => [Number(value).toFixed(2), name]}
            />
            <Legend wrapperStyle={{ fontSize: 12, color: p.textSecondary }} />
            <Line type="monotone" dataKey="capWeighted" name="Cap-weighted (actual)" stroke={p.series[0]} strokeWidth={2} dot={false} />
            <Line type="monotone" dataKey="equalWeighted" name="Equal-weighted (hypothetical)" stroke={p.series[1]} strokeWidth={2} dot={false} />
          </LineChart>
        </ResponsiveContainer>
      ) : (
        <ResponsiveContainer width="100%" height={320}>
          <LineChart data={spreadData} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
            <CartesianGrid stroke={p.gridline} vertical={false} />
            <XAxis dataKey="date" tickFormatter={formatDateShort} tick={{ fill: p.textMuted, fontSize: 11 }} axisLine={{ stroke: p.baseline }} tickLine={false} minTickGap={40} />
            <YAxis tick={{ fill: p.textMuted, fontSize: 11 }} axisLine={false} tickLine={false} width={48} tickFormatter={(v) => `${v.toFixed(0)}bp`} />
            <ReferenceLine y={0} stroke={p.baseline} />
            <Tooltip
              contentStyle={{ background: p.surface, border: `1px solid ${p.gridline}`, borderRadius: 8, fontSize: 12 }}
              labelFormatter={(v) => formatDateShort(String(v))}
              formatter={(value) => [`${Number(value).toFixed(1)}bp`, "Cap − equal spread"]}
            />
            <Line type="monotone" dataKey="spreadBps" name="Cap − equal spread" stroke={p.series[6]} strokeWidth={2} dot={false} />
          </LineChart>
        </ResponsiveContainer>
      )}
      <p className="mt-2 text-xs text-[var(--text-muted)]">
        When the cap-weighted line rises faster than equal-weighted, mega-caps are outpacing the broader market — a
        sign the index is being driven by a narrow group of large constituents.
      </p>
    </div>
  );
}
