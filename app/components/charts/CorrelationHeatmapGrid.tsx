"use client";

import { useState } from "react";
import { useChartPalette } from "@/lib/theme-colors";
import { lerpColor } from "@/lib/color";

function correlationColor(value: number, neutral: string, up: string, down: string): string {
  const t = Math.max(-1, Math.min(1, value));
  return t >= 0 ? lerpColor(neutral, up, t) : lerpColor(neutral, down, -t);
}

export default function CorrelationHeatmapGrid({ tickers, get }: { tickers: string[]; get: (a: string, b: string) => number }) {
  const p = useChartPalette();
  const [hover, setHover] = useState<{ a: string; b: string; v: number } | null>(null);
  const isDark = p.surface === "#1a1a19";
  const neutral = isDark ? "#383835" : "#f0efec";
  const cell = tickers.length > 24 ? 22 : tickers.length > 16 ? 28 : 34;
  const showValue = cell >= 28;

  return (
    <div>
      <div className="scroll-x">
        <div className="inline-block">
          <div className="flex" style={{ marginLeft: cell * 3 }}>
            {tickers.map((t) => (
              <div
                key={t}
                style={{ width: cell, height: cell * 3 }}
                className="flex items-end justify-center text-[10px] text-[var(--text-muted)]"
              >
                <span style={{ writingMode: "vertical-rl", transform: "rotate(180deg)" }}>{t}</span>
              </div>
            ))}
          </div>
          {tickers.map((rowTicker) => (
            <div key={rowTicker} className="flex">
              <div style={{ width: cell * 3, height: cell }} className="flex items-center justify-end pr-1.5 text-[10px] text-[var(--text-muted)]">
                {rowTicker}
              </div>
              {tickers.map((colTicker) => {
                const v = get(rowTicker, colTicker);
                return (
                  <div
                    key={colTicker}
                    onMouseEnter={() => setHover({ a: rowTicker, b: colTicker, v })}
                    onMouseLeave={() => setHover(null)}
                    style={{ width: cell, height: cell, background: correlationColor(v, neutral, p.series[0], p.series[7]) }}
                    className="border border-[var(--surface-1)] flex items-center justify-center text-[9px]"
                    title={`${rowTicker} vs ${colTicker}: ${v.toFixed(2)}`}
                  >
                    {showValue && <span style={{ color: Math.abs(v) > 0.55 ? "#ffffff" : p.textPrimary }}>{v.toFixed(1)}</span>}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </div>
      <div className="mt-3 flex items-center justify-between text-xs text-[var(--text-secondary)]">
        <div className="flex items-center gap-2">
          <span>-1.0</span>
          <div className="h-3 w-32 rounded" style={{ background: `linear-gradient(to right, ${p.series[7]}, ${neutral}, ${p.series[0]})` }} />
          <span>+1.0</span>
          <span className="text-[var(--text-muted)]">daily-return correlation</span>
        </div>
        {hover && (
          <div className="tabular">
            {hover.a} × {hover.b}: <span className="font-medium">{hover.v.toFixed(3)}</span>
          </div>
        )}
      </div>
    </div>
  );
}
