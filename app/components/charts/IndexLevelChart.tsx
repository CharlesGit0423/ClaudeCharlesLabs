"use client";

import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useChartPalette } from "@/lib/theme-colors";
import { formatDateShort } from "@/lib/format";

export default function IndexLevelChart({ data }: { data: { date: string; capWeighted: number }[] }) {
  const p = useChartPalette();

  return (
    <ResponsiveContainer width="100%" height={220}>
      <AreaChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
        <defs>
          <linearGradient id="indexFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={p.series[0]} stopOpacity={0.28} />
            <stop offset="100%" stopColor={p.series[0]} stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid stroke={p.gridline} vertical={false} />
        <XAxis
          dataKey="date"
          tickFormatter={formatDateShort}
          tick={{ fill: p.textMuted, fontSize: 11 }}
          axisLine={{ stroke: p.baseline }}
          tickLine={false}
          minTickGap={40}
        />
        <YAxis
          domain={["dataMin - 2", "dataMax + 2"]}
          tick={{ fill: p.textMuted, fontSize: 11 }}
          axisLine={false}
          tickLine={false}
          width={40}
        />
        <Tooltip
          contentStyle={{ background: p.surface, border: `1px solid ${p.gridline}`, borderRadius: 8, fontSize: 12 }}
          labelStyle={{ color: p.textSecondary }}
          labelFormatter={(v) => formatDateShort(String(v))}
          formatter={(value) => [Number(value).toFixed(2), "Index level"]}
        />
        <Area type="monotone" dataKey="capWeighted" stroke={p.series[0]} strokeWidth={2} fill="url(#indexFill)" dot={false} />
      </AreaChart>
    </ResponsiveContainer>
  );
}
