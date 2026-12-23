import { Color, type BufferGeometry } from "three";
import { describe, expect, it } from "vitest";
import { bodyParts } from "./body.ts";

const BLUE = "#2f64a8";
const RED = "#b5443c";

/** Whether any of the part is painted `colour`. */
function has(part: BufferGeometry, colour: string): boolean {
  const c = part.getAttribute("color");
  const want = new Color(colour);
  return Array.from({ length: c.count }, (_, i) => i).some(
    (i) => Math.hypot(c.getX(i) - want.r, c.getY(i) - want.g, c.getZ(i) - want.b) < 1e-6,
  );
}

describe("bodyParts", () => {
  it("gives two players the same geometry, but for the parts with their colour on", () => {
    const a = bodyParts(BLUE);
    const b = bodyParts(RED);
    const own = Object.keys(a).filter((k) => a[k as keyof typeof a] !== b[k as keyof typeof b]);
    expect(own.toSorted()).toEqual(["chest", "freeUpperArm", "upperArm"]);
    for (const k of ["chest", "freeUpperArm", "upperArm"] as const) {
      expect([has(a[k], BLUE), has(a[k], RED)]).toEqual([true, false]);
      expect([has(b[k], BLUE), has(b[k], RED)]).toEqual([false, true]);
    }
  });

  it("puts the parts the right way round from their joints", () => {
    const { foot, forearm, racket, shin } = bodyParts(BLUE);
    for (const g of [foot, forearm, racket, shin]) g.computeBoundingBox();
    // The toes point forwards, the shin hangs down, and the racket arm lies along +x.
    expect(foot.boundingBox!.max.z).toBeGreaterThan(-foot.boundingBox!.min.z);
    expect(shin.boundingBox!.min.y).toBeLessThan(-0.4);
    expect(forearm.boundingBox!.max.x).toBeGreaterThan(0.25);
    // Law 4: at most 680 mm overall.
    expect(racket.boundingBox!.max.x).toBeCloseTo(0.68, 1);
  });
});
