"use client";

import { Area, AreaChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useChartPalette } from "@/lib/theme-colors";
import { formatDateShort } from "@/lib/format";

export default function RelativeStrengthChart({ ticker, data }: { ticker: string; data: { date: string; value: number }[] }) {
  const p = useChartPalette();
  const last = data[data.length - 1]?.value ?? 100;
  const up = last >= 100;

  return (
    <ResponsiveContainer width="100%" height={320}>
      <AreaChart data={data} margin={{ top: 8, right: 16, bottom: 0, left: 0 }}>
        <defs>
          <linearGradient id="rsFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={up ? p.up : p.down} stopOpacity={0.25} />
            <stop offset="100%" stopColor={up ? p.up : p.down} stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid stroke={p.gridline} vertical={false} />
        <XAxis dataKey="date" tickFormatter={formatDateShort} tick={{ fill: p.textMuted, fontSize: 11 }} axisLine={{ stroke: p.baseline }} tickLine={false} minTickGap={40} />
        <YAxis tick={{ fill: p.textMuted, fontSize: 11 }} axisLine={false} tickLine={false} width={44} domain={["dataMin - 2", "dataMax + 2"]} />
        <ReferenceLine y={100} stroke={p.baseline} strokeDasharray="4 3" label={{ value: "Index", position: "insideTopRight", fill: p.textMuted, fontSize: 11 }} />
        <Tooltip
          contentStyle={{ background: p.surface, border: `1px solid ${p.gridline}`, borderRadius: 8, fontSize: 12 }}
          labelFormatter={(v) => formatDateShort(String(v))}
          formatter={(value) => [Number(value).toFixed(2), `${ticker} / S&P 500 (indexed)`]}
        />
        <Area type="monotone" dataKey="value" stroke={up ? p.up : p.down} strokeWidth={2} fill="url(#rsFill)" dot={false} />
      </AreaChart>
    </ResponsiveContainer>
  );
}
