import { Vector3 } from "three";
import { describe, expect, it } from "vitest";
import { aiInput, FRESH } from "../ai/ai.ts";
import { viewOf } from "../ai/headless.ts";
import { AI_PRESETS } from "../ai/presets.ts";
import { standardCourt as court } from "../court/standard.ts";
import { athleteOf, playStep, startPlay } from "../game/play.ts";
import { FOLLOW_THROUGH, playerCapsule, type Athlete, type Swinging } from "../game/player.ts";
import { SHOT_TYPES } from "../input/input.ts";
import { forwardZ } from "../player/movement.ts";
import { handPosition, SERVE_STYLES } from "../player/serve.ts";
import { SWING_TIME } from "../player/timing.ts";
import { vec, type Vec3 } from "../sim/vec.ts";
import { createWorld } from "../sim/world.ts";
import { seeded } from "../util/random.ts";
import { drawFigure, type Figure } from "./figure.ts";
import {
  drawArm,
  racketCentre,
  REST,
  strokePose,
  type DrawnArm,
  type Stroke,
} from "./racketArm.ts";
import { createSoon } from "./soon.ts";

const gap = (p: Vector3, at: Vec3) => p.distanceTo(new Vector3(at.x, at.y, at.z));

const stroke = (s: Partial<Stroke>): Stroke => ({
  shot: "drive",
  serve: null,
  backhand: false,
  at: vec(-0.7, 1, 0.3),
  lead: SWING_TIME,
  ...s,
});

describe("strokePose", () => {
  it("puts the middle of the racket on the ball at contact, high and low, on both sides", () => {
    for (const shot of SHOT_TYPES)
      for (const backhand of [false, true])
        for (const across of [0.55, 0.7, 0.8])
          for (const height of [0.4, 0.6, 1, 1.4, 1.8])
            for (const ahead of [0, 0.3, 0.5]) {
              const at = vec(backhand ? across : -across, height, ahead);
              const c = racketCentre(strokePose(stroke({ shot, backhand, at }), 0));
              expect(gap(c, at), `${shot} ${JSON.stringify(at)}`).toBeLessThan(0.1);
            }
  });

  it.each(SERVE_STYLES.map((s, i) => [s.name, s, i] as const))(
    "meets the contact point at contact for the %s, and is well away a fifth of the swing either side",
    (_, style, serve) => {
      const at = handPosition({ x: 0, z: 0 }, "service", style.contactHeight);
      const s = stroke({ serve, at });
      expect(gap(racketCentre(strokePose(s, 0)), at)).toBeLessThan(0.1);
      for (const t of [-0.05, 0.05])
        expect(gap(racketCentre(strokePose(s, t)), at)).toBeGreaterThan(0.1);
    },
  );

  it("bends the knees for a low ball only", () => {
    expect(strokePose(stroke({}), 0).crouch).toBe(0);
    expect(strokePose(stroke({ at: vec(-0.7, 0.2, 0.3) }), 0).crouch).toBeGreaterThan(0.2);
  });

  it("stretches towards a ball out of reach, without bending down", () => {
    const at = vec(-3, 1, 0.3);
    const p = strokePose(stroke({ at }), 0);
    const c = racketCentre(p).sub(p.shoulder);
    expect(c.angleTo(new Vector3(at.x, at.y, at.z).sub(p.shoulder))).toBeLessThan(1e-3);
    expect(c.length()).toBeGreaterThan(1);
    expect(p.crouch).toBe(0);
  });

  it("cuts from high to low, and drives and lobs from low to high", () => {
    for (const backhand of [false, true]) {
      const at = vec(backhand ? 0.7 : -0.7, 1.1, 0.3);
      const heights = (shot: Stroke["shot"]) =>
        [-0.06, 0, 0.06].map((t) => racketCentre(strokePose(stroke({ shot, backhand, at }), t)).y);
      const [a, b, c] = heights("cut");
      expect(a).toBeGreaterThan(b!);
      expect(b).toBeGreaterThan(c!);
      for (const shot of ["drive", "lob"] as const) {
        const [a, b, c] = heights(shot);
        expect(a).toBeLessThan(b!);
        expect(b).toBeLessThan(c!);
      }
    }
  });
});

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

/** An auto-hit at `time`, as the game leaves it. */
const autoHit = (time: number, at: Vec3): Swinging => ({
  start: time - SWING_TIME,
  path: [],
  backhand: at.x > 0,
  contact: true,
  at,
  serve: false,
});

const FRAME = 1 / 60;
const centre = (d: DrawnArm) => racketCentre(d.pose);

describe("drawArm", () => {
  it("takes the racket back for an auto-hit that's coming, and meets the ball", () => {
    for (const at of [vec(-0.7, 0.8, 0.3), vec(0.7, 0.8, 0.3)]) {
      let d = drawArm(null, athlete(), 0);
      let behind = Infinity;
      for (let time = 0; time < 0.3; time += FRAME) {
        d = drawArm(d, athlete(), time, { time: 0.3, at });
        behind = Math.min(behind, centre(d).z);
      }
      expect(behind).toBeLessThan(0);
      d = drawArm(d, athlete({ swing: autoHit(0.3, at) }), 0.3);
      expect(gap(centre(d), at)).toBeLessThan(0.1);
    }
  });

  it("aims at the ball from the other end too", () => {
    const at = vec(0.7, 0.8, -0.3);
    const d = drawArm(null, athlete({ end: "hazard", swing: autoHit(1, at) }), 1);
    expect(gap(centre(d), vec(-0.7, 0.8, 0.3))).toBeLessThan(0.1);
  });

  it("keeps the arm on the same shoulder for a backhand", () => {
    const d = drawArm(null, athlete({ swing: autoHit(1, vec(0.7, 1, 0.3)) }), 1);
    expect(d.pose.shoulder.x).toBeLessThan(0);
  });

  it("swings at the usual spot when the ball is nowhere near", () => {
    const d = drawArm(null, athlete({ swing: autoHit(1, vec(0, 1, 5)) }), 1);
    expect(gap(centre(d), vec(-0.7, 1, 0.3))).toBeLessThan(0.1);
  });

  it("catches up with a hit it had no warning of, without a jump", () => {
    const at = vec(0.7, 1, 0.3);
    const swing = autoHit(1, at);
    let d = drawArm(null, athlete(), 1 - FRAME);
    const first = d.pose.arm.clone();
    d = drawArm(d, athlete({ swing }), 1);
    expect(first.angleTo(d.pose.arm)).toBeLessThan(0.5);
  });

  it("eases back to rest after the swing", () => {
    const swing = autoHit(1, vec(-0.7, 1, 0.3));
    let d = drawArm(null, athlete({ swing }), 1 + FOLLOW_THROUGH);
    const end = centre(d);
    d = drawArm(d, athlete(), 1 + FOLLOW_THROUGH + FRAME);
    const moved = centre(d).distanceTo(end);
    expect(moved).toBeGreaterThan(0);
    expect(moved).toBeLessThan(0.25);
    for (let i = 2; i < 60; i++) d = drawArm(d, athlete(), 1 + FOLLOW_THROUGH + i * FRAME);
    expect(centre(d).distanceTo(racketCentre(REST))).toBeLessThan(0.01);
  });

  it("starts afresh when the player is put somewhere else", () => {
    const swing = autoHit(1, vec(-0.7, 1, 0.3));
    const d = drawArm(null, athlete({ swing }), 1);
    const motion = { position: { x: 2, z: -9 }, velocity: { x: 0, z: 0 } };
    expect(drawArm(d, athlete({ motion }), 1 + FRAME).pose).toBe(REST);
    expect(drawArm(d, athlete({ end: "hazard" }), 1 + FRAME).pose).toBe(REST);
  });
});

describe("the arm in a match", () => {
  it("meets balls in reach and never jumps, with auto-hit and without", () => {
    const world = createWorld(court);
    const random = seeded(1);
    const ids = ["auto", "swing"] as const;
    const config = { players: ids, sets: 1, suddenDeath: false } as const;
    let s = startPlay(world, config, random, { auto: "Player", swing: "Opponent" }).state;
    const memory = { auto: FRESH, swing: FRESH };
    const drawn: Partial<Record<string, Figure>> = {};
    const soon = createSoon(world);
    const gaps: Record<(typeof ids)[number], number[]> = { auto: [], swing: [] };
    // Over the most the arm turns (25 rad/s) and the shoulder slides (3 m/s).
    const fastest = { turn: -Infinity, slide: -Infinity };
    for (let i = 1; s.sim.time < 120; i++) {
      const inputs = Object.fromEntries(
        ids.map((id) => {
          const a = athleteOf(s, id);
          const r = aiInput(
            world,
            viewOf(s, id),
            AI_PRESETS.medium,
            memory[id],
            random,
            playerCapsule(a),
          );
          memory[id] = r.memory;
          // Auto-hit plays the rallies; the service still needs a swing.
          return [id, id === "auto" && !a.serve ? { ...r.input, swing: false } : r.input];
        }),
      );
      const r = playStep(world, s, inputs, ["auto"]);
      s = r.state;
      const hit = r.events.find((e) => e.type === "racketHit");
      if (i % 4 !== 0 && !hit) continue;
      for (const id of ids) {
        const a = athleteOf(s, id);
        const before = drawn[id] ?? null;
        const last = before?.arm;
        // Struck at the start of the step.
        const struck = hit?.type === "racketHit" && hit.player === id;
        const time = struck ? a.struck! : s.sim.time;
        const coming = id === "auto" ? soon(a, s.sim, s.rally) : null;
        const { arm: d } = (drawn[id] = drawFigure(before, a, time, coming, s.sim.ball.position));
        if (last && last.athlete.end === a.end && last.athlete.serve === a.serve) {
          const dt = time - last.time;
          fastest.turn = Math.max(fastest.turn, last.pose.arm.angleTo(d.pose.arm) - 25 * dt);
          const slid = last.pose.shoulder.distanceTo(d.pose.shoulder);
          fastest.slide = Math.max(fastest.slide, slid - 3 * dt);
        }
        if (!struck) continue;
        const { x, y, z } = a.swing!.at!;
        const at = vec(x * forwardZ(a.end), y, z * forwardZ(a.end));
        const across = Math.hypot(at.x, at.z);
        if (y < 0.3 || y > 2.2 || across > 0.85) continue;
        gaps[id].push(gap(centre(d), at));
      }
    }
    expect(fastest.turn).toBeLessThan(1e-6);
    expect(fastest.slide).toBeLessThan(1e-6);
    for (const id of ids) {
      expect(gaps[id].length).toBeGreaterThan(3);
      expect(Math.max(...gaps[id])).toBeLessThan(0.1);
    }
  });
});
