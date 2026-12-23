import { describe, expect, it } from "vitest";
import type { Athlete } from "../game/player.ts";
import { vec } from "../sim/vec.ts";
import { drawFigure, elsewhere } from "./figure.ts";
import { racketCentre } from "./racketArm.ts";

const FRAME = 1 / 60;

const athlete = (o: Partial<Athlete> = {}): Athlete => ({
  id: "p",
  motion: { position: { x: 0, z: -5 }, velocity: { x: 0, z: 0 } },
  end: "service",
  shot: "cut",
  serveStyle: 0,
  swing: null,
  serve: null,
  struck: null,
  ...o,
});

describe("drawFigure", () => {
  it("meets the ball at contact while leaning into a run", () => {
    for (const x of [4.5, -4.5])
      for (const across of [0.7, -0.7]) {
        const motion = { position: { x: 0, z: -5 }, velocity: { x, z: 0 } };
        const at = vec(across, 1, 0.3);
        let f = drawFigure(null, athlete(), 0);
        for (let t = FRAME; t < 0.3; t += FRAME)
          f = drawFigure(f, athlete({ motion }), t, { time: 0.3, at });
        expect(f.stance.lean.side * x).toBeGreaterThan(0);
        const swing = { start: 0.05, path: [], backhand: across > 0, contact: true, serve: false };
        f = drawFigure(f, athlete({ motion, swing: { ...swing, at } }), 0.3);
        expect(racketCentre(f.arm.pose).distanceTo(at)).toBeLessThan(0.1);
      }
  });

  it("watches the ball, from either end", () => {
    for (const end of ["service", "hazard"] as const) {
      const f = end === "service" ? 1 : -1;
      // To the player's left, and up.
      const ball = vec(3 * f, 4, -5 + 4 * f);
      const { look } = drawFigure(null, athlete({ end }), 0, null, ball);
      expect(look.yaw).toBeGreaterThan(0.4);
      expect(look.pitch).toBeGreaterThan(0.2);
    }
  });

  it("stands up to serve, and waits with bent knees otherwise", () => {
    expect(drawFigure(null, athlete({ serve: "ready" }), 0).arm.pose.crouch).toBe(0);
    const { crouch, tilt } = drawFigure(null, athlete(), 0).arm.pose;
    expect(crouch).toBeGreaterThan(0.05);
    expect(tilt.forward).toBeGreaterThan(0.1);
  });

  it("knows a new place from a run", () => {
    const last = drawFigure(null, athlete(), 0);
    const at = (x: number) =>
      athlete({ motion: { position: { x, z: -5 }, velocity: { x, z: 0 } } });
    expect(elsewhere(last, at(0.1), FRAME)).toBe(false);
    expect(elsewhere(last, at(2), FRAME)).toBe(true);
    expect(elsewhere(last, athlete({ end: "hazard" }), FRAME)).toBe(true);
    // And starts afresh there.
    expect(drawFigure(last, at(2), FRAME).stance.lean).toEqual({ forward: 0, side: 0 });
  });
});
