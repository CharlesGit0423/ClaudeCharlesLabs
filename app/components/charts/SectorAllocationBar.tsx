"use client";

import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useChartPalette } from "@/lib/theme-colors";
import { formatPercent } from "@/lib/format";

export interface AllocationDatum {
  sector: string;
  portfolioWeight: number;
  benchmarkWeight: number;
}

export default function SectorAllocationBar({ data }: { data: AllocationDatum[] }) {
  const p = useChartPalette();
  const sorted = [...data].sort((a, b) => b.benchmarkWeight - a.benchmarkWeight);

  return (
    <ResponsiveContainer width="100%" height={340}>
      <BarChart data={sorted} layout="vertical" margin={{ top: 4, right: 24, bottom: 4, left: 4 }} barCategoryGap={10}>
        <CartesianGrid stroke={p.gridline} horizontal={false} />
        <XAxis type="number" tickFormatter={(v) => formatPercent(v, 0)} tick={{ fill: p.textMuted, fontSize: 11 }} axisLine={{ stroke: p.baseline }} tickLine={false} />
        <YAxis type="category" dataKey="sector" width={170} tick={{ fill: p.textSecondary, fontSize: 12 }} axisLine={false} tickLine={false} />
        <Tooltip
          cursor={{ fill: p.gridline, opacity: 0.4 }}
          contentStyle={{ background: p.surface, border: `1px solid ${p.gridline}`, borderRadius: 8, fontSize: 12 }}
          labelStyle={{ color: p.textPrimary, fontWeight: 600 }}
          formatter={(value, name) => [formatPercent(Number(value)), name]}
        />
        <Legend wrapperStyle={{ fontSize: 12, color: p.textSecondary }} />
        <Bar dataKey="portfolioWeight" name="Portfolio" fill={p.series[0]} radius={[0, 4, 4, 0]} />
        <Bar dataKey="benchmarkWeight" name="S&P 500 (benchmark)" fill={p.series[1]} radius={[0, 4, 4, 0]} />
      </BarChart>
    </ResponsiveContainer>
  );
}
