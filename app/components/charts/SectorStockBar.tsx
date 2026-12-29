"use client";

import { Bar, BarChart, CartesianGrid, Cell, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useChartPalette } from "@/lib/theme-colors";
import { formatPercent } from "@/lib/format";

export interface StockReturnDatum {
  ticker: string;
  return: number;
}

export default function SectorStockBar({ data, average }: { data: StockReturnDatum[]; average: number }) {
  const p = useChartPalette();
  const sorted = [...data].sort((a, b) => b.return - a.return);

  return (
    <ResponsiveContainer width="100%" height={Math.max(240, sorted.length * 22)}>
      <BarChart data={sorted} layout="vertical" margin={{ top: 4, right: 24, bottom: 4, left: 4 }} barCategoryGap={4}>
        <CartesianGrid stroke={p.gridline} horizontal={false} />
        <XAxis type="number" tickFormatter={(v) => formatPercent(v, 0)} tick={{ fill: p.textMuted, fontSize: 11 }} axisLine={{ stroke: p.baseline }} tickLine={false} />
        <YAxis type="category" dataKey="ticker" width={56} tick={{ fill: p.textSecondary, fontSize: 11 }} axisLine={false} tickLine={false} />
        <ReferenceLine x={average} stroke={p.series[6]} strokeDasharray="4 3" label={{ value: "Sector avg", position: "insideTopRight", fill: p.series[6], fontSize: 11 }} />
        <Tooltip
          cursor={{ fill: p.gridline, opacity: 0.4 }}
          contentStyle={{ background: p.surface, border: `1px solid ${p.gridline}`, borderRadius: 8, fontSize: 12 }}
          labelStyle={{ color: p.textPrimary, fontWeight: 600 }}
          formatter={(value) => [formatPercent(Number(value)), "Return"]}
        />
        <Bar dataKey="return" radius={[0, 4, 4, 0]}>
          {sorted.map((d, i) => (
            <Cell key={i} fill={d.return >= 0 ? p.up : p.down} />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}
