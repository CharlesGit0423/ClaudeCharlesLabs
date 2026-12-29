function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace("#", "");
  const bigint = parseInt(clean, 16);
  return [(bigint >> 16) & 255, (bigint >> 8) & 255, bigint & 255];
}

function rgbToHex([r, g, b]: [number, number, number]): string {
  const toHex = (v: number) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export function lerpColor(a: string, b: string, t: number): string {
  const ca = hexToRgb(a);
  const cb = hexToRgb(b);
  const clamped = Math.max(0, Math.min(1, t));
  const mixed: [number, number, number] = [
    ca[0] + (cb[0] - ca[0]) * clamped,
    ca[1] + (cb[1] - ca[1]) * clamped,
    ca[2] + (cb[2] - ca[2]) * clamped,
  ];
  return rgbToHex(mixed);
}

/** Diverging color for a signed percentage value, clamped at +/- maxAbsPercent, through a neutral midpoint. */
export function divergingPercentColor(
  value: number,
  maxAbsPercent: number,
  neutral: string,
  up: string,
  down: string
): string {
  const t = Math.max(-1, Math.min(1, value / maxAbsPercent));
  return t >= 0 ? lerpColor(neutral, up, t) : lerpColor(neutral, down, -t);
}
