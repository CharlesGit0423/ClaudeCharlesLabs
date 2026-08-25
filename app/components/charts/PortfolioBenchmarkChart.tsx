"use client";

import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useChartPalette } from "@/lib/theme-colors";
import { formatDateShort } from "@/lib/format";

export default function PortfolioBenchmarkChart({ dates, portfolio, benchmark }: { dates: string[]; portfolio: number[]; benchmark: number[] }) {
  const p = useChartPalette();
  const data = dates.map((date, i) => ({ date, portfolio: portfolio[i], benchmark: benchmark[i] }));

  return (
    <ResponsiveContainer width="100%" height={300}>
      <LineChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
        <CartesianGrid stroke={p.gridline} vertical={false} />
        <XAxis dataKey="date" tickFormatter={formatDateShort} tick={{ fill: p.textMuted, fontSize: 11 }} axisLine={{ stroke: p.baseline }} tickLine={false} minTickGap={40} />
        <YAxis tick={{ fill: p.textMuted, fontSize: 11 }} axisLine={false} tickLine={false} width={44} domain={["dataMin - 2", "dataMax + 2"]} />
        <Tooltip
          contentStyle={{ background: p.surface, border: `1px solid ${p.gridline}`, borderRadius: 8, fontSize: 12 }}
          labelFormatter={(v) => formatDateShort(String(v))}
          formatter={(value, name) => [Number(value).toFixed(2), name]}
        />
        <Legend wrapperStyle={{ fontSize: 12, color: p.textSecondary }} />
        <Line type="monotone" dataKey="portfolio" name="Portfolio" stroke={p.series[0]} strokeWidth={2} dot={false} />
        <Line type="monotone" dataKey="benchmark" name="S&P 500 (benchmark)" stroke={p.series[1]} strokeWidth={2} dot={false} />
      </LineChart>
    </ResponsiveContainer>
  );
}
