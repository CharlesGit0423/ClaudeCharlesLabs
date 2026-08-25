"use client";

import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useChartPalette } from "@/lib/theme-colors";
import { formatPercent } from "@/lib/format";

export default function ConcentrationCurve({ cumulativeWeights }: { cumulativeWeights: number[] }) {
  const p = useChartPalette();
  const data = cumulativeWeights.map((w, i) => ({ rank: i + 1, cumulative: w }));

  return (
    <ResponsiveContainer width="100%" height={260}>
      <AreaChart data={data} margin={{ top: 8, right: 16, bottom: 0, left: 0 }}>
        <defs>
          <linearGradient id="concFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={p.series[6]} stopOpacity={0.3} />
            <stop offset="100%" stopColor={p.series[6]} stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid stroke={p.gridline} vertical={false} />
        <XAxis dataKey="rank" tick={{ fill: p.textMuted, fontSize: 11 }} axisLine={{ stroke: p.baseline }} tickLine={false} label={{ value: "Constituents, ranked by weight", position: "insideBottom", offset: -2, fill: p.textMuted, fontSize: 11 }} />
        <YAxis tickFormatter={(v) => formatPercent(v, 0)} tick={{ fill: p.textMuted, fontSize: 11 }} axisLine={false} tickLine={false} width={44} />
        <Tooltip
          contentStyle={{ background: p.surface, border: `1px solid ${p.gridline}`, borderRadius: 8, fontSize: 12 }}
          labelFormatter={(v) => `Top ${v} constituents`}
          formatter={(value) => [formatPercent(Number(value), 2), "Cumulative weight"]}
        />
        <Area type="monotone" dataKey="cumulative" stroke={p.series[6]} strokeWidth={2} fill="url(#concFill)" dot={false} />
      </AreaChart>
    </ResponsiveContainer>
  );
}
