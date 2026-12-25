import { expect, it, vi } from "vitest";
import { standardCourt as court } from "../court/standard.ts";
import { athleteOf, playStep, startPlay, type PlayState } from "../game/play.ts";
import { playerCapsule } from "../game/player.ts";
import { IDLE } from "../input/input.ts";
import { startRally } from "../rules/rally.ts";
import { scale, vec, ZERO } from "../sim/vec.ts";
import { createWorld, initialState } from "../sim/world.ts";
import { seeded } from "../util/random.ts";
import { aiInput, basePosition, FRESH } from "./ai.ts";
import { viewOf } from "./headless.ts";
import { AI_PRESETS } from "./presets.ts";

// Hardly any cut loses the rest now (254), so here every one is skied out of court.
vi.mock("../player/shot.ts", async (original) => {
  const actual = await original<typeof import("../player/shot.ts")>();
  const planShot: typeof actual.planShot = (...args) => {
    const plan = actual.planShot(...args);
    if (args[2] !== "cut") return plan;
    const normal = vec(0, Math.SQRT1_2, Math.SQRT1_2);
    return { ...plan, racket: { ...plan.racket, normal, velocity: scale(normal, 25) } };
  };
  return { ...actual, planShot };
});

const world = createWorld(court);

/** The shot the AI has picked by the time it strikes a ball coming at it down the court. */
function shotAt(counter: number) {
  const config = { players: ["a", "b"] as const, sets: 1 as const, suddenDeath: false };
  const start = startPlay(world, config, () => 0.2, { a: "Player", b: "Opponent" }).state;
  const motion = { position: basePosition(world, "service"), velocity: { x: 0, z: 0 } };
  const ball = { position: vec(0, 1.5, 6), velocity: vec(0, 4, -15), spin: ZERO };
  let s: PlayState = {
    ...start,
    athletes: start.athletes.map((a) =>
      a.id === "a" ? { ...a, serve: null, motion } : a,
    ) as never,
    sim: { ...initialState(ball, start.sim.time), lastHitTime: start.sim.time },
    rally: startRally(start.rally.setup, "b"),
  };
  const plain = { ambition: 0, craft: 0, drive: 0, boast: 0, judgement: 0, timing: 0, noise: 0 };
  const preset = { ...AI_PRESETS.hard, ...plain, counter };
  const random = seeded(1);
  let memory = FRESH;
  for (let i = 0; i < 240 * 5; i++) {
    const r = aiInput(
      world,
      viewOf(s, "a"),
      preset,
      memory,
      random,
      playerCapsule(athleteOf(s, "a")),
    );
    memory = r.memory;
    const step = playStep(world, s, { a: r.input, b: IDLE });
    s = step.state;
    if (step.events.some((e) => e.type === "racketHit")) return athleteOf(s, "a").shot;
  }
  return null;
}

it("drives the ball back if it checks its cut and that would lose the rest", () => {
  expect(shotAt(0)).toBe("cut");
  expect(shotAt(1)).toBe("drive");
});
