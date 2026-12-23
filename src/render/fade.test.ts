import { describe, expect, it } from "vitest";
import { FADE, FADED, fadeOpacity, nextFade } from "./fade.ts";

const FRAME = 1 / 60;

describe("nextFade", () => {
  it("fades out, then in, then stays solid", () => {
    let t = FADED;
    expect(fadeOpacity(t)).toBe(1);
    // The player is moved, and stays drawn at the old place until faded out.
    const seen: number[] = [];
    while (seen.length < 60) {
      t = nextFade(t, seen.length === 0 || t < FADE, FRAME);
      seen.push(fadeOpacity(t));
    }
    const low = seen.indexOf(0);
    expect(low).toBeGreaterThan(0);
    expect(low * FRAME).toBeLessThan(FADE + 2 * FRAME);
    const out = seen.slice(0, low + 1);
    const back = seen.slice(low);
    expect(out).toEqual(out.toSorted((a, b) => b - a));
    expect(back).toEqual(back.toSorted((a, b) => a - b));
    expect(seen.at(-1)).toBe(1);
  });

  it("always shows the moment between, however slow the frames", () => {
    const t = nextFade(nextFade(FADED, true, 1), true, 1);
    expect(t).toBe(FADE);
    expect(fadeOpacity(t)).toBe(0);
  });

  it("turns back from as faint as it was when moved again coming in", () => {
    const t = FADE + 0.25 * FADE;
    expect(fadeOpacity(nextFade(t, true, 0))).toBeCloseTo(fadeOpacity(t), 9);
    expect(nextFade(t, true, 0)).toBeLessThan(FADE);
  });
});
