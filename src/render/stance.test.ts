import { Vector3 } from "three";
import { describe, expect, it } from "vitest";
import type { Side } from "../court/types.ts";
import type { Athlete } from "../game/player.ts";
import { vec } from "../sim/vec.ts";
import {
  addTilt,
  chestTurn,
  followLook,
  HEAD_Y,
  hipTurn,
  lookAt,
  MAX_LOOK,
  nextStance,
  onChest,
  UPRIGHT,
  type Stance,
} from "./stance.ts";

const FRAME = 1 / 60;

const running = (x: number, z: number, end: Side = "service"): Athlete => ({
  id: "p",
  motion: { position: { x: 0, z: 0 }, velocity: { x, z } },
  end,
  shot: "cut",
  serveStyle: 0,
  swing: null,
  serve: null,
  struck: null,
});

/** The stance after `time` seconds of the athlete doing the same. */
function after(time: number, a: Athlete, from: Stance | null = null): Stance {
  let s = from ?? nextStance(null, running(0, 0, a.end), 0);
  for (let t = 0; t < time; t += FRAME) s = nextStance(s, a, FRAME);
  return s;
}

describe("the chest", () => {
  it("tips the way it leans, and turns to the left", () => {
    const top = new Vector3(0, 1.8, 0);
    expect(onChest(top, 0, { forward: 0.2, side: 0 }).z).toBeGreaterThan(0.1);
    expect(onChest(top, 0, { forward: 0, side: 0.2 }).x).toBeGreaterThan(0.1);
    // The right shoulder comes forward.
    expect(onChest(new Vector3(-0.2, 1.4, 0), 0.5, UPRIGHT).z).toBeGreaterThan(0.05);
  });

  it("only tips so far", () => {
    const t = addTilt({ forward: 0.5, side: 0 }, { forward: 0.5, side: 1 });
    expect(Math.hypot(t.forward, t.side)).toBeLessThan(0.62);
    expect(t.forward).toBeCloseTo(t.side, 9);
  });
});

describe("nextStance", () => {
  it("leans into a start, less once running, and back into a stop", () => {
    const start = after(0.15, running(0, 4.5));
    const steady = after(2, running(0, 4.5));
    const stop = after(0.15, running(0, 0), steady);
    expect(steady.lean.forward).toBeGreaterThan(0.02);
    expect(start.lean.forward).toBeGreaterThan(1.5 * steady.lean.forward);
    expect(stop.lean.forward).toBeLessThan(0);
    const still = after(2, running(0, 0), stop);
    expect(Math.abs(still.lean.forward)).toBeLessThan(0.005);
  });

  it("leans and turns the hips to the side they run, from either end", () => {
    for (const x of [4.5, -4.5])
      for (const end of ["service", "hazard"] as const) {
        const left = Math.sign(x) * (end === "service" ? 1 : -1);
        const s = after(1, running(x, 0, end));
        expect(s.lean.side * left).toBeGreaterThan(0);
        // Part of the way: a quarter turn would be square to the net.
        expect(s.hips * left).toBeGreaterThan(0.6);
        expect(s.hips * left).toBeLessThan(1);
      }
  });

  it("keeps facing the net running forwards and back", () => {
    for (const z of [4.5, -4.5]) expect(after(1, running(0, z)).hips).toBeCloseTo(0, 9);
  });

  it("holds still while the game is frozen", () => {
    const s = after(0.1, running(4, 1));
    expect(nextStance(s, running(4, 1), 0)).toEqual(s);
  });

  it("turns the hips part of the way with the chest", () => {
    const turn = hipTurn(after(0, running(0, 0)), 1);
    expect(turn).toBeGreaterThan(0.2);
    expect(turn).toBeLessThan(0.7);
  });
});

describe("lookAt", () => {
  const head = new Vector3(0, HEAD_Y, 0);

  it("faces the ball within the neck's limits, whatever the chest is doing", () => {
    for (const [turn, tilt] of [
      [0, UPRIGHT],
      [0.4, { forward: 0.2, side: -0.1 }],
      [-0.4, { forward: 0.1, side: 0.2 }],
    ] as const)
      for (const ball of [vec(0, 1, 5), vec(1.5, 1.2, 3), vec(-2, 3, 4)]) {
        const chest = chestTurn(turn, tilt);
        const at = onChest(head, turn, tilt);
        const { yaw, pitch } = lookAt(ball, at, chest);
        const nose = new Vector3(
          Math.sin(yaw) * Math.cos(pitch),
          Math.sin(pitch),
          Math.cos(yaw) * Math.cos(pitch),
        ).applyQuaternion(chest);
        expect(nose.angleTo(new Vector3(ball.x, ball.y, ball.z).sub(at))).toBeLessThan(1e-6);
      }
  });

  it("turns no further than the neck goes", () => {
    const at = (x: number, y: number, z: number) =>
      lookAt(vec(x, y, z), head, chestTurn(0, UPRIGHT));
    expect(at(1, 1.6, -5).yaw).toBe(MAX_LOOK.yaw);
    expect(at(-1, 1.6, -5).yaw).toBe(-MAX_LOOK.yaw);
    expect(at(0, 9, 0.1).pitch).toBe(MAX_LOOK.up);
    expect(at(0, 0, 0.1).pitch).toBe(-MAX_LOOK.down);
  });

  it("turns there over a few frames, not at once", () => {
    const from = { yaw: -1, pitch: 0 };
    const to = { yaw: 1, pitch: 0.5 };
    let look = followLook(from, to, FRAME);
    expect(look.yaw).toBeLessThan(-0.5);
    for (let i = 0; i < 40; i++) look = followLook(look, to, FRAME);
    expect(look.yaw).toBeCloseTo(1, 1);
  });
});
