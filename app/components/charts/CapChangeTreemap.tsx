"use client";

import { ResponsiveContainer, Tooltip, Treemap } from "recharts";
import { useChartPalette } from "@/lib/theme-colors";
import { divergingPercentColor } from "@/lib/color";
import { formatCompactUsd, formatPercentPoints } from "@/lib/format";

export interface TreemapDatum {
  ticker: string;
  sector: string;
  marketCap: number;
  changePercent: number;
}

interface NodeProps {
  x: number;
  y: number;
  width: number;
  height: number;
  ticker?: string;
  changePercent?: number;
}

function makeContent(neutral: string, up: string, down: string, textPrimary: string) {
  function TileContent(props: NodeProps) {
    const { x, y, width, height, ticker, changePercent } = props;
    if (ticker === undefined || changePercent === undefined) return null;
    const fill = divergingPercentColor(changePercent, 3, neutral, up, down);
    const showLabel = width > 44 && height > 28;
    const showPct = width > 44 && height > 42;
    return (
      <g>
        <rect x={x} y={y} width={width} height={height} fill={fill} stroke={neutral} strokeWidth={1.5} rx={3} />
        {showLabel && (
          <text x={x + width / 2} y={y + height / 2 - (showPct ? 6 : 0)} textAnchor="middle" fontSize={Math.min(13, width / 6)} fontWeight={600} fill={textPrimary}>
            {ticker}
          </text>
        )}
        {showPct && (
          <text x={x + width / 2} y={y + height / 2 + 12} textAnchor="middle" fontSize={11} fill={textPrimary} opacity={0.85}>
            {changePercent >= 0 ? "+" : ""}
            {changePercent.toFixed(1)}%
          </text>
        )}
      </g>
    );
  }
  return TileContent;
}

export default function CapChangeTreemap({ data, height = 420 }: { data: TreemapDatum[]; height?: number }) {
  const p = useChartPalette();
  const treemapData = data.map((d) => ({ name: d.ticker, size: d.marketCap, ticker: d.ticker, sector: d.sector, changePercent: d.changePercent }));
  const isDark = p.surface === "#1a1a19";
  const neutral = isDark ? "#383835" : "#f0efec";
  const tileText = isDark ? "#ffffff" : "#0b0b0b";

  return (
    <ResponsiveContainer width="100%" height={height}>
      <Treemap
        data={treemapData}
        dataKey="size"
        aspectRatio={4 / 3}
        stroke={neutral}
        isAnimationActive={false}
        content={makeContent(neutral, p.up, p.down, tileText) as never}
      >
        <Tooltip
          contentStyle={{ background: p.surface, border: `1px solid ${p.gridline}`, borderRadius: 8, fontSize: 12 }}
          labelStyle={{ color: p.textPrimary, fontWeight: 600 }}
          formatter={(value, _name, item) => {
            const payload = item?.payload as { ticker: string; sector: string; changePercent: number } | undefined;
            return [
              `${formatCompactUsd(Number(value))} market cap · ${payload ? formatPercentPoints(payload.changePercent) : ""}`,
              payload?.sector ?? "",
            ];
          }}
          labelFormatter={() => ""}
        />
      </Treemap>
    </ResponsiveContainer>
  );
}
