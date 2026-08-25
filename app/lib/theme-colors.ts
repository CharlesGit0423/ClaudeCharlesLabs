"use client";

import { useEffectiveTheme } from "@/lib/hooks/useEffectiveTheme";

export const LIGHT_PALETTE = {
  surface: "#fcfcfb",
  textPrimary: "#0b0b0b",
  textSecondary: "#52514e",
  textMuted: "#898781",
  gridline: "#e1e0d9",
  baseline: "#c3c2b7",
  up: "#006300",
  down: "#d03b3b",
  series: ["#2a78d6", "#eb6834", "#1baf7a", "#eda100", "#e87ba4", "#008300", "#4a3aa7", "#e34948"],
  seq: ["#cde2fb", "#9ec5f4", "#6da7ec", "#3987e5", "#256abf", "#0d366b"],
};

export const DARK_PALETTE = {
  surface: "#1a1a19",
  textPrimary: "#ffffff",
  textSecondary: "#c3c2b7",
  textMuted: "#898781",
  gridline: "#2c2c2a",
  baseline: "#383835",
  up: "#0ca30c",
  down: "#e66767",
  series: ["#3987e5", "#d95926", "#199e70", "#c98500", "#d55181", "#008300", "#9085e9", "#e66767"],
  seq: ["#cde2fb", "#9ec5f4", "#6da7ec", "#3987e5", "#256abf", "#0d366b"],
};

export type ChartPalette = typeof LIGHT_PALETTE;

export function useChartPalette(): ChartPalette {
  const theme = useEffectiveTheme();
  return theme === "dark" ? DARK_PALETTE : LIGHT_PALETTE;
}
