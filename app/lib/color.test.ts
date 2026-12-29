import { describe, expect, it } from "vitest";
import { lerpColor, divergingPercentColor } from "@/lib/color";

describe("lerpColor", () => {
  it("returns the start color at t=0 and end color at t=1", () => {
    expect(lerpColor("#000000", "#ffffff", 0)).toBe("#000000");
    expect(lerpColor("#000000", "#ffffff", 1)).toBe("#ffffff");
  });

  it("clamps t outside [0, 1]", () => {
    expect(lerpColor("#000000", "#ffffff", -5)).toBe("#000000");
    expect(lerpColor("#000000", "#ffffff", 5)).toBe("#ffffff");
  });

  it("interpolates the midpoint of a grayscale ramp", () => {
    expect(lerpColor("#000000", "#ffffff", 0.5)).toBe("#808080");
  });
});

describe("divergingPercentColor", () => {
  const neutral = "#f0efec";
  const up = "#006300";
  const down = "#d03b3b";

  it("returns the neutral color at zero", () => {
    expect(divergingPercentColor(0, 3, neutral, up, down)).toBe(neutral);
  });

  it("returns the up color at/above the positive clamp", () => {
    expect(divergingPercentColor(3, 3, neutral, up, down)).toBe(up);
    expect(divergingPercentColor(10, 3, neutral, up, down)).toBe(up);
  });

  it("returns the down color at/below the negative clamp", () => {
    expect(divergingPercentColor(-3, 3, neutral, up, down)).toBe(down);
    expect(divergingPercentColor(-10, 3, neutral, up, down)).toBe(down);
  });
});
