import { describe, expect, it } from "vitest";
import { standardCourt as court } from "../court/standard.ts";
import {
  ballPixels,
  ballScale,
  createTrail,
  drawnTurn,
  groundHeight,
  groundUnder,
  jumped,
  shadowOpacity,
  shadowSize,
  trailOpacity,
} from "./ballLook.ts";

const hw = court.floor.width / 2;
const hl = court.floor.length / 2;
const { edgeHeight, wallHeight, depth } = court.penthouses;

describe("the drawn ball's size", () => {
  const focal = 1 / Math.tan((55 / 2) * (Math.PI / 180));
  /** Pixels across on a 650 px high screen, as life and as drawn. */
  const across = (distance: number) => {
    const real = ballPixels(0.0315, distance, 650, focal);
    return { real, drawn: real * ballScale(real) };
  };

  it("is about 4 px at 20 m, where it was 2", () => {
    expect(across(20).real).toBeCloseTo(2, 1);
    expect(across(20).drawn).toBeGreaterThan(3.8);
    expect(across(20).drawn).toBeLessThan(4.2);
  });

  it("is true to life near the player, and never more than twice that", () => {
    expect(ballScale(across(4).real)).toBe(1);
    expect(ballScale(across(100).real)).toBe(2);
  });

  it("still shrinks all the way as the ball goes away", () => {
    for (let d = 1; d < 40; d++) expect(across(d + 1).drawn).toBeLessThan(across(d).drawn);
  });
});

describe("the ball's shadow", () => {
  it("falls on the floor inside the walls, however high the ball is", () => {
    for (const y of [0.03, 2, 8]) expect(groundUnder(court, { x: 1, y, z: -5 })).toBe("floor");
    expect(groundHeight(court, "floor", { x: 1, y: 2, z: -5 })).toBe(0);
  });

  it("falls on each roof when the ball is over it", () => {
    const over = (x: number, z: number) => groundUnder(court, { x, y: 4, z });
    expect(over(hw + 1, 3)).toBe("side");
    expect(over(0, -hl - 1)).toBe("dedans");
    expect(over(0, hl + 1)).toBe("grille");
    // Either side of the hip where two roofs meet.
    expect(over(hw + 1, hl + 0.9)).toBe("side");
    expect(over(hw + 0.9, hl + 1)).toBe("grille");
  });

  it("follows the slope of the roof", () => {
    const at = (x: number) => groundHeight(court, "side", { x, y: 4, z: 0 });
    expect(at(hw)).toBeCloseTo(edgeHeight);
    expect(at(hw + depth.side)).toBeCloseTo(wallHeight);
    expect(groundHeight(court, "dedans", { x: 0, y: 4, z: -hl - depth.dedans })).toBeCloseTo(
      wallHeight,
    );
    expect(groundHeight(court, "grille", { x: 0, y: 4, z: hl })).toBeCloseTo(edgeHeight);
  });

  it("isn't drawn for a ball in an opening, under the roof", () => {
    expect(groundUnder(court, { x: hw + 0.2, y: 1.5, z: -8 })).toBeNull();
    expect(groundUnder(court, { x: 0, y: 1.5, z: -hl - 0.2 })).toBeNull();
  });

  it("gets smaller and fainter as the ball rises, but never goes", () => {
    for (let h = 0; h < 9; h++) {
      expect(shadowSize(h + 1)).toBeLessThan(shadowSize(h));
      expect(shadowOpacity(h + 1)).toBeLessThan(shadowOpacity(h));
    }
    expect(shadowOpacity(0)).toBe(1);
    expect(shadowOpacity(9)).toBeGreaterThan(0.6);
    expect(shadowSize(9)).toBeGreaterThan(0.3);
  });
});

describe("the drawn spin", () => {
  it("is slow enough to follow at 60 frames a second, and faster for more spin", () => {
    // Seams that look the same every half turn seem to go backwards past a quarter turn a frame.
    expect(drawnTurn(400) / 60).toBeLessThan(Math.PI / 4);
    expect(drawnTurn(160)).toBeGreaterThan(drawnTurn(30));
    expect(drawnTurn(1)).toBeCloseTo(1, 1);
  });
});

describe("the ball's trail", () => {
  it("shows only behind a fast ball, and stays faint", () => {
    expect(trailOpacity(5)).toBe(0);
    expect(trailOpacity(12)).toBeGreaterThan(0);
    expect(trailOpacity(24)).toBeGreaterThan(trailOpacity(12));
    expect(trailOpacity(60)).toBeLessThan(0.5);
  });

  it("goes back through where the ball has been, round a bounce", () => {
    const trail = createTrail();
    const out = new Float32Array(3);
    // More points than it keeps, so the oldest are dropped.
    for (let i = 0; i <= 100; i++) trail.add(i, { x: i, y: Math.abs(i - 95), z: 0 });
    trail.at(100, out, 0);
    expect([...out]).toEqual([100, 5, 0]);
    trail.at(97.5, out, 0);
    expect([...out]).toEqual([97.5, 2.5, 0]);
    trail.at(90, out, 0);
    expect([...out]).toEqual([90, 5, 0]);
    // Before anything it remembers: the oldest.
    trail.at(0, out, 0);
    expect(out[0]).toBe(69);
  });

  it("starts afresh with a new ball", () => {
    const trail = createTrail();
    const out = new Float32Array(3);
    trail.add(0, { x: 5, y: 5, z: 5 });
    trail.clear();
    trail.add(1, { x: 1, y: 2, z: 3 });
    trail.at(0, out, 0);
    expect([...out]).toEqual([1, 2, 3]);
  });

  it("tells a feed or a reset from a fast ball", () => {
    expect(jumped(30 / 60, 1 / 60)).toBe(false);
    expect(jumped(3, 1 / 10)).toBe(false);
    expect(jumped(3, 1 / 60)).toBe(true);
    expect(jumped(0, -1)).toBe(true);
  });
});
