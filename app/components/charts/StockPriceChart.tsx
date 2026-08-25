"use client";

import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useChartPalette } from "@/lib/theme-colors";
import { formatDateShort } from "@/lib/format";

export interface PricePoint {
  date: string;
  close: number;
  sma50: number | null;
  sma200: number | null;
}

export default function StockPriceChart({ data }: { data: PricePoint[] }) {
  const p = useChartPalette();

  return (
    <ResponsiveContainer width="100%" height={340}>
      <LineChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
        <CartesianGrid stroke={p.gridline} vertical={false} />
        <XAxis dataKey="date" tickFormatter={formatDateShort} tick={{ fill: p.textMuted, fontSize: 11 }} axisLine={{ stroke: p.baseline }} tickLine={false} minTickGap={40} />
        <YAxis domain={["dataMin - 5", "dataMax + 5"]} tick={{ fill: p.textMuted, fontSize: 11 }} axisLine={false} tickLine={false} width={48} tickFormatter={(v) => `$${v.toFixed(0)}`} />
        <Tooltip
          contentStyle={{ background: p.surface, border: `1px solid ${p.gridline}`, borderRadius: 8, fontSize: 12 }}
          labelFormatter={(v) => formatDateShort(String(v))}
          formatter={(value, name) => [`$${Number(value).toFixed(2)}`, name]}
        />
        <Legend wrapperStyle={{ fontSize: 12, color: p.textSecondary }} />
        <Line type="monotone" dataKey="close" name="Close" stroke={p.series[0]} strokeWidth={2} dot={false} />
        <Line type="monotone" dataKey="sma50" name="50-day MA" stroke={p.series[3]} strokeWidth={1.5} dot={false} strokeDasharray="4 2" />
        <Line type="monotone" dataKey="sma200" name="200-day MA" stroke={p.series[6]} strokeWidth={1.5} dot={false} strokeDasharray="4 2" />
      </LineChart>
    </ResponsiveContainer>
  );
}
