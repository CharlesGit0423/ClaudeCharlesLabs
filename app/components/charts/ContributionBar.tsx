"use client";

import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useChartPalette } from "@/lib/theme-colors";
import { formatPercentPoints } from "@/lib/format";

export interface ContributionDatum {
  ticker: string;
  contributionBps: number; // basis points of index return
}

export default function ContributionBar({ data }: { data: ContributionDatum[] }) {
  const p = useChartPalette();
  const sorted = [...data].sort((a, b) => b.contributionBps - a.contributionBps);

  return (
    <ResponsiveContainer width="100%" height={Math.max(260, sorted.length * 20)}>
      <BarChart data={sorted} layout="vertical" margin={{ top: 4, right: 32, bottom: 4, left: 4 }} barCategoryGap={3}>
        <CartesianGrid stroke={p.gridline} horizontal={false} />
        <XAxis type="number" tickFormatter={(v) => `${v.toFixed(0)}bp`} tick={{ fill: p.textMuted, fontSize: 11 }} axisLine={{ stroke: p.baseline }} tickLine={false} />
        <YAxis type="category" dataKey="ticker" width={56} tick={{ fill: p.textSecondary, fontSize: 11 }} axisLine={false} tickLine={false} />
        <Tooltip
          cursor={{ fill: p.gridline, opacity: 0.4 }}
          contentStyle={{ background: p.surface, border: `1px solid ${p.gridline}`, borderRadius: 8, fontSize: 12 }}
          labelStyle={{ color: p.textPrimary, fontWeight: 600 }}
          formatter={(value) => [formatPercentPoints(Number(value) / 100, 3) + " index pts", "Contribution"]}
        />
        <Bar dataKey="contributionBps" radius={[0, 4, 4, 0]}>
          {sorted.map((d, i) => (
            <Cell key={i} fill={d.contributionBps >= 0 ? p.up : p.down} />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}
