import { describe, expect, it } from "vitest";
import { chaseName } from "../court/chase.ts";
import { standardCourt as court } from "../court/standard.ts";
import { athleteOf, playStep, startPlay, type PlayState } from "../game/play.ts";
import { idealOffset, playerCapsule, serveMiss, type Athlete } from "../game/player.ts";
import { IDLE, type InputState } from "../input/input.ts";
import { SERVE_STYLES, serveSpot, toss } from "../player/serve.ts";
import { aimAt, planShot } from "../player/shot.ts";
import { grade, SWING_TIME } from "../player/timing.ts";
import { rally, startRally, type RallyState } from "../rules/rally.ts";
import { hit } from "../sim/racket.ts";
import { vec, ZERO } from "../sim/vec.ts";
import { createWorld, initialState, predict, STEP } from "../sim/world.ts";
import {
  aiInput,
  basePosition,
  FRESH,
  gaussian,
  outcomeValue,
  serveContact,
  type AiMemory,
} from "./ai.ts";
import { viewOf } from "./headless.ts";
import { seeded } from "../util/random.ts";
import { AI_PRESETS, type AiPreset } from "./presets.ts";

const world = createWorld(court);
const config = { players: ["a", "b"] as const, sets: 1 as const, suddenDeath: false };
const labels = { a: "Player", b: "Opponent" };

/** Steps with `ai` playing `id` and the other player idle, until the rest is decided. */
function play(state: PlayState, id: string, preset: AiPreset, seed: number) {
  const random = seeded(seed);
  let memory: AiMemory = FRESH;
  let s = state;
  const hits: string[] = [];
  const calls: string[] = [];
  for (let i = 0; i < 240 * 12 && s.phase === "play"; i++) {
    const r = aiInput(
      world,
      viewOf(s, id),
      preset,
      memory,
      random,
      playerCapsule(athleteOf(s, id)),
    );
    memory = r.memory;
    const inputs: Record<string, InputState> = { a: IDLE, b: IDLE, [id]: r.input };
    const step = playStep(world, s, inputs);
    s = step.state;
    calls.push(...step.calls.map((c) => c.id));
    for (const e of step.events) if (e.type === "racketHit") hits.push(e.player);
  }
  return { state: s, hits, calls };
}

describe("outcomeValue", () => {
  const long = chaseName(court, { side: "hazard", distance: 5 });
  const short = chaseName(court, { side: "hazard", distance: 0.5 });
  const chase = (call = long) => ({ kind: "chase", call, reason: "chaseLaid" }) as const;

  it("values a won rest above a lost one", () => {
    const point = (winner: string) => ({ kind: "point", winner, reason: "dedans" }) as const;
    expect(outcomeValue(world, point("b"), "b", "hazard")).toBe(1);
    expect(outcomeValue(world, point("a"), "b", "hazard")).toBe(0);
  });

  it("is glad of the server's fault", () => {
    const fault = { kind: "fault", reason: "faultDrop" } as const;
    expect(outcomeValue(world, fault, "b", "hazard")).toBeGreaterThan(0.5);
    expect(outcomeValue(world, fault, "a", "service")).toBeLessThan(0.5);
  });

  it("prefers a long chase at its own end, which is easy to beat later", () => {
    const mine = (c: ReturnType<typeof chase>) => outcomeValue(world, c, "b", "hazard");
    expect(mine(chase(long))).toBeGreaterThan(mine(chase(short)));
    expect(outcomeValue(world, chase(short), "a", "service")).toBeGreaterThan(mine(chase(short)));
  });
});

describe("the AI", () => {
  const start = startPlay(world, config, () => 0.2, labels).state;

  it("serves a good service most of the time", () => {
    const good = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].filter((seed) =>
      play(start, "a", AI_PRESETS.hard, seed).calls.includes("goodService"),
    );
    expect(good.length).toBeGreaterThanOrEqual(8);
  });

  it("serves just as well when player b wins the toss", () => {
    // Force the toss, so player b serves whatever the seed.
    const b = startPlay(world, config, () => 0.9, labels).state;
    expect(b.match.server).toBe("b");
    const serves = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((seed) =>
      play(b, "b", AI_PRESETS.hard, seed),
    );
    expect(serves.every((s) => s.hits[0] === "b")).toBe(true);
    const good = serves.filter((s) => s.calls.includes("goodService"));
    expect(good.length).toBeGreaterThanOrEqual(8);
  });

  it("returns a good service", () => {
    // The human's Railroad, served perfectly from the practice tests' timing.
    const returned = [1, 2, 3, 4, 5, 6].filter((seed) => {
      const served = play(start, "a", AI_PRESETS.hard, seed);
      if (!served.calls.includes("goodService")) return false;
      const random = seeded(seed);
      let memory: Record<string, AiMemory> = { a: FRESH, b: FRESH };
      let s = start;
      for (let i = 0; i < 240 * 12 && s.phase === "play"; i++) {
        const inputs: Record<string, InputState> = {};
        for (const id of ["a", "b"]) {
          const preset = AI_PRESETS.hard;
          const r = aiInput(
            world,
            viewOf(s, id),
            preset,
            memory[id]!,
            random,
            playerCapsule(athleteOf(s, id)),
          );
          memory = { ...memory, [id]: r.memory };
          inputs[id] = r.input;
        }
        const step = playStep(world, s, inputs);
        if (step.events.some((e) => e.type === "racketHit" && e.player === "b")) return true;
        s = step.state;
      }
      return false;
    });
    expect(returned.length).toBeGreaterThanOrEqual(4);
  });

  it("lets a ball go that would lay a chase it can easily beat", () => {
    // A soft ball dropping just over the net at the hazard end.
    const from = vec(0, 2.5, -1);
    const target = vec(0, world.ball.radius, 1);
    const velocity = aimAt(world.ball, from, target, ZERO, { elevation: 0.3 });
    const struck: PlayState = {
      ...start,
      // The receiver close enough to reach it.
      athletes: start.athletes.map((a) =>
        a.id === "b"
          ? { ...a, motion: { position: { x: 1, z: 4 }, velocity: { x: 0, z: 0 } } }
          : { ...a, serve: null },
      ) as never,
      sim: initialState({ position: from, velocity, spin: ZERO }, start.sim.time),
      rally: startRally(start.rally.setup, "a"),
    };
    // Perfectly placed and timed, so only the decision is tested, not its stroke.
    const sure = (judgement: number) => ({ ...AI_PRESETS.hard, judgement, timing: 0, noise: 0 });
    // Without weighing it up, it plays the ball.
    expect(play(struck, "b", sure(0), 1).hits).toEqual(["b"]);
    const { hits, state } = play(struck, "b", sure(1), 1);
    expect(hits).toEqual([]);
    expect(state.rally.outcome).toMatchObject({
      kind: "chase",
      call: { mark: { side: "hazard" } },
    });
  });
});

describe("choosing a stroke", () => {
  const start = startPlay(world, config, () => 0.2, labels).state;
  /** Player a's drive landing deep at the hazard end, with b waiting there. */
  const struck: PlayState = {
    ...start,
    athletes: start.athletes.map((a) =>
      a.id === "b"
        ? { ...a, motion: { position: { x: 1.5, z: 8 }, velocity: { x: 0, z: 0 } } }
        : { ...a, serve: null },
    ) as never,
    sim: initialState(
      {
        position: vec(0, 1.2, -6),
        velocity: aimAt(world.ball, vec(0, 1.2, -6), vec(1, world.ball.radius, 5), ZERO, {
          elevation: 0.15,
        }),
        spin: ZERO,
      },
      start.sim.time,
    ),
    rally: startRally(start.rally.setup, "a"),
  };
  /** A soft ball dropping near the net, with b defending a chase at the hazard end. */
  const defending: PlayState = {
    ...struck,
    athletes: struck.athletes.map((a) =>
      a.id === "b" ? { ...a, motion: { ...a.motion, position: { x: 1, z: 5 } } } : a,
    ) as never,
    sim: initialState(
      {
        position: vec(0, 2.5, -1),
        velocity: aimAt(world.ball, vec(0, 2.5, -1), vec(0, world.ball.radius, 2), ZERO, {
          elevation: 0.5,
        }),
        spin: ZERO,
      },
      start.sim.time,
    ),
    rally: startRally(
      { ...start.rally.setup, playingFor: chaseName(court, { side: "hazard", distance: 1 }) },
      "a",
    ),
  };
  // Perfect in its stroke, so only the choice is tested.
  const exact = (ambition: number, craft = 0) => ({
    ...AI_PRESETS.hard,
    ambition,
    craft,
    drive: 0,
    boast: 0,
    timing: 0,
    noise: 0,
    aim: 0,
    judgement: 0,
  });

  it("goes for the Dedans from the hazard end when a stroke would go in", () => {
    const { hits, state } = play(struck, "b", exact(1), 1);
    expect(hits).toEqual(["b"]);
    expect(state.rally.outcome).toMatchObject({ kind: "point", winner: "b", reason: "dedans" });
  });

  it("drives into the Dedans when the forecast says it would go in", () => {
    const { hits, state } = play(struck, "b", { ...exact(0), drive: 1 }, 1);
    expect(hits).toEqual(["b"]);
    expect(athleteOf(state, "b").shot).toBe("drive");
    expect(state.rally.outcome).toMatchObject({ kind: "point", winner: "b", reason: "dedans" });
  });

  it("plays safe without the ambition", () => {
    const { hits, state } = play(struck, "b", exact(0), 1);
    expect(hits).toEqual(["b"]);
    expect(state.rally.outcome).not.toMatchObject({ reason: "dedans" });
  });

  it("lays a shorter chase from the hazard end with craft", () => {
    const chase = (craft: number) => {
      const { hits, state } = play(struck, "b", exact(0, craft), 1);
      expect(hits).toEqual(["b"]);
      const o = state.rally.outcome;
      expect(o).toMatchObject({ kind: "chase", call: { mark: { side: "service" } } });
      return o?.kind === "chase" ? o.call.mark.distance : NaN;
    };
    const crafted = chase(1);
    expect(crafted).toBeLessThan(2);
    expect(crafted).toBeLessThan(chase(0));
  });

  /** The stroke b settles on for a ball it meets at `height`, `back` from the net. */
  function strokeAt(
    height: number,
    back: number,
    wants: Partial<AiPreset>,
    setup = start.rally.setup,
  ) {
    const b = athleteOf(start, "b");
    const me: Athlete = { ...b, motion: { ...b.motion, position: { x: 0, z: back } } };
    const o = idealOffset(me.end, false);
    // Near the top of a bounce, so it's struck close to where it is now.
    const at = vec(o.x, height, back + o.z);
    const sim = initialState({ position: at, velocity: vec(0, 1.5, 0), spin: ZERO }, 3);
    const rest = { ...startRally(setup, "a"), crossed: true, drop: "hazard" as const };
    const preset = { ...exact(0), reaction: 0, ...wants };
    const view = { me, sim, rally: rest, live: true, since: 0 };
    let memory: AiMemory = FRESH;
    for (let i = 0; i < 60; i++)
      memory = aiInput(world, view, preset, memory, seeded(1), playerCapsule(me)).memory;
    expect(memory.plan?.swingAt).not.toBeNull();
    expect(memory.plan?.choosing).toBeNull();
    return memory.plan?.stroke.shot;
  }

  it("drives a ball that suits it, but not a low one near the net", () => {
    expect(strokeAt(0.5, 10, { drive: 1 })).toBe("drive");
    expect(strokeAt(0.5, 10, { drive: 0 })).toBe("cut");
    expect(strokeAt(0.25, 3, { drive: 1 })).toBe("cut");
  });

  it("boasts when defending a chase, but not from the back of the court", () => {
    expect(strokeAt(0.9, 5, { boast: 1 }, defending.rally.setup)).toBe("boast");
    expect(strokeAt(0.9, 11, { boast: 1 }, defending.rally.setup)).toBe("cut");
  });

  it("wins the rest with a boast nobody returns when defending a chase", () => {
    // Any Fall at the service end wins, unless it beats the chase.
    const { hits, state } = play(defending, "b", { ...exact(0), boast: 1 }, 1);
    expect(hits).toEqual(["b"]);
    expect(athleteOf(state, "b").shot).toBe("boast");
    expect(state.rally.outcome).toMatchObject({ kind: "point", winner: "b" });
  });
});

describe("returning a drive", () => {
  const start = startPlay(world, config, () => 0.2, labels).state;
  /** Player b's clean drive for the Dedans from `x`, `back` from the net, with a waiting there. */
  const driven = (x: number, back: number): PlayState => {
    const ball = { position: vec(x, 0.9, back), velocity: vec(0, 0, 5), spin: ZERO };
    const aim = { x: 0, y: 1 };
    const { racket } = planShot(world, "b", "drive", ball, "hazard", aim, grade(0, false));
    const rest = { ...startRally(start.rally.setup, "a"), crossed: true, drop: "hazard" as const };
    const struck = hit(world.ball, initialState(ball, start.sim.time), racket);
    return {
      ...start,
      athletes: start.athletes.map((a) =>
        a.id === "a"
          ? {
              ...a,
              serve: null,
              motion: { position: basePosition(world, "service"), velocity: { x: 0, z: 0 } },
            }
          : a,
      ) as never,
      sim: struck.state,
      rally: struck.events.reduce<RallyState>((r, e) => rally(r, e).state, rest),
    };
  };
  const drives = [-2, 0, 2].flatMap((x) => [6, 8, 10].map((back) => driven(x, back)));

  it("goes into the Dedans if it's left", () => {
    const idle = { ...AI_PRESETS.hard, reaction: 60 };
    for (const d of drives)
      expect(play(d, "a", idle, 1).state.rally.outcome).toMatchObject({ reason: "dedans" });
  });

  it("gets a racket to most drives at the Dedans at Hard", () => {
    const seeds = [1, 2, 3, 4, 5, 6];
    const tries = seeds.flatMap((seed) => drives.map((d) => play(d, "a", AI_PRESETS.hard, seed)));
    const reached = tries.filter((t) => t.hits.length > 0);
    expect(reached.length / tries.length).toBeGreaterThan(0.75);
  });

  it("drives back a ball its cut would send out of court", () => {
    // Perfect in its stroke, so only the choice is tested.
    const exact = (counter: number) => ({
      ...AI_PRESETS.hard,
      ambition: 0,
      craft: 0,
      drive: 0,
      boast: 0,
      timing: 0,
      noise: 0,
      aim: 0,
      counter,
    });
    const out = (counter: number) =>
      drives.filter((d) => {
        const { hits, state } = play(d, "a", exact(counter), 1);
        expect(hits).toEqual(["a"]);
        const o = state.rally.outcome;
        return o?.kind === "point" && o.reason === "outOfCourt";
      }).length;
    expect(out(0)).toBeGreaterThan(0);
    expect(out(1)).toBe(0);
  });
});

describe("playing off a chase", () => {
  const start = startPlay(world, config, () => 0.2, labels).state;
  // Playing off a chase of a yard at the service end: a defends it there.
  const setup = {
    ...start.rally.setup,
    playingFor: chaseName(court, { side: "service", distance: 0.9144 }),
  };
  // b's soft ball from the hazard end, falling far worse than a yard.
  const from = vec(0, 1.5, 6);
  const velocity = aimAt(world.ball, from, vec(1, world.ball.radius, -6), ZERO, {
    elevation: 0.5,
  });
  const struck: PlayState = {
    ...start,
    athletes: start.athletes.map((a) =>
      a.id === "a"
        ? { ...a, serve: null, motion: { position: { x: 1, z: -8 }, velocity: { x: 0, z: 0 } } }
        : a,
    ) as never,
    sim: initialState({ position: from, velocity, spin: ZERO }, start.sim.time),
    rally: { ...startRally(setup, "b"), crossed: true },
  };
  const careless = { ...AI_PRESETS.hard, judgement: 0, timing: 0 };

  it("lets a ball go that falls worse than the chase it defends", () => {
    // Without craft or judgement, it plays the ball.
    expect(play(struck, "a", { ...careless, craft: 0 }, 1).hits).toEqual(["a"]);
    const { hits, state } = play(struck, "a", { ...careless, craft: 1 }, 1);
    expect(hits).toEqual([]);
    expect(state.rally.outcome).toMatchObject({ kind: "point", winner: "a", reason: "chaseLost" });
  });
});

describe("planning a stroke", () => {
  const start = startPlay(world, config, () => 0.2, labels).state;

  it("never plans a contact closer than SWING_TIME", () => {
    // A ball that has dropped, rising gently just in front of the receiver's
    // forehand: in reach from now until well after SWING_TIME.
    const b = athleteOf(start, "b");
    const me: Athlete = {
      ...b,
      serve: null,
      motion: { position: { x: 1, z: 6 }, velocity: { x: 0, z: 0 } },
    };
    const o = idealOffset(me.end, false);
    const from = vec(1 + o.x, 0.9, 6 + o.z);
    const sim = initialState({ position: from, velocity: vec(0, 1.5, 0), spin: ZERO }, 3);
    const rally = { ...startRally(start.rally.setup, "a"), crossed: true, drop: "hazard" as const };
    const sure = { ...AI_PRESETS.hard, reaction: 0, timing: 0, noise: 0, judgement: 0 };
    const view = { me, sim, rally, live: true, since: 0 };
    const { memory } = aiInput(world, view, sure, FRESH, seeded(1), playerCapsule(me));
    // With perfect timing it swings SWING_TIME before contact: not before now.
    expect(memory.plan?.swingAt).toBeGreaterThanOrEqual(3);
  });
});

describe("gaussian", () => {
  it("is 0 when the first draw is 0", () => {
    const draws = [0, 0.3];
    expect(gaussian(() => draws.shift()!)).toBe(0);
  });

  it("has mean 0 and spread 1, and stays finite at the ends of [0, 1)", () => {
    const random = seeded(42);
    const xs = Array.from({ length: 20_000 }, () => gaussian(random));
    const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
    const variance = xs.reduce((a, b) => a + (b - mean) ** 2, 0) / xs.length;
    expect(Math.abs(mean)).toBeLessThan(0.05);
    expect(variance).toBeGreaterThan(0.9);
    expect(variance).toBeLessThan(1.1);
    expect(Number.isFinite(gaussian(() => 1 - Number.EPSILON))).toBe(true);
  });
});

describe("basePosition", () => {
  const hl = court.floor.length / 2;

  it("waits in the middle of its own end, nearer the wall where it guards the Dedans", () => {
    expect(basePosition(world, "service")).toEqual({ x: 0.5, z: -(hl - 3.5) });
    expect(basePosition(world, "hazard")).toEqual({ x: 0.5, z: hl - 5 });
  });

  it("waits nearer the Dedans wall when defending a short chase there", () => {
    const rest = (side: "service" | "hazard", distance: number) =>
      startRally({
        court,
        server: "a",
        receiver: "b",
        playingFor: chaseName(court, { side, distance }),
      });
    expect(basePosition(world, "service", rest("service", 0.5))).toEqual({ x: 0.5, z: -(hl - 3) });
    expect(basePosition(world, "service", rest("service", 2))).toEqual({ x: 0.5, z: -(hl - 3.5) });
    // A long chase, or one at the other end, leaves it in the middle.
    expect(basePosition(world, "service", rest("service", 6))).toEqual({ x: 0.5, z: -(hl - 3.5) });
    expect(basePosition(world, "service", rest("hazard", 1))).toEqual({ x: 0.5, z: -(hl - 3.5) });
  });
});

describe("serveContact", () => {
  it.each(SERVE_STYLES.map((s, i) => [s.name, i] as const))(
    "meets a tossed %s at the serving hand",
    (_, serveStyle) => {
      const me: Athlete = {
        id: "a",
        motion: { position: serveSpot(court), velocity: { x: 0, z: 0 } },
        end: "service",
        shot: "cut",
        serveStyle,
        swing: null,
        serve: "tossed",
        struck: null,
      };
      const style = SERVE_STYLES[serveStyle]!;
      const sim = initialState(toss(style, me.motion.position, "service", world.ball.gravity), 3);
      const t = serveContact(world, me, sim);
      // Far enough ahead for a swing pressed now to meet it.
      expect(t - 3).toBeGreaterThanOrEqual(SWING_TIME);
      expect(t).toBeLessThan(5);
      const path = predict(world, sim, 2).path;
      const i = Math.round((t - 3) / STEP);
      expect(serveMiss(me, path[i]!)).toBeLessThan(0.02);
      // On its way down: an overarm toss passes the height too soon going up.
      expect(path[i + 1]!.y).toBeLessThan(path[i]!.y);
    },
  );
});

/**
 * Plays AI against AI for `seconds` from the start of a match, calling `see`
 * with each player's view, input and memory every step. The AI thinks in `mind`.
 */
function watch(
  presets: Readonly<Record<string, AiPreset>>,
  seed: number,
  seconds: number,
  see: (view: ReturnType<typeof viewOf>, input: InputState, memory: AiMemory) => void,
  mind = world,
) {
  const random = seeded(seed);
  let s = startPlay(world, config, random, labels).state;
  let memory: Record<string, AiMemory> = { a: FRESH, b: FRESH };
  while (s.phase !== "over" && s.sim.time < seconds) {
    const inputs: Record<string, InputState> = {};
    for (const id of ["a", "b"]) {
      const view = viewOf(s, id);
      const r = aiInput(mind, view, presets[id]!, memory[id]!, random, playerCapsule(view.me));
      see(view, r.input, r.memory);
      memory = { ...memory, [id]: r.memory };
      inputs[id] = r.input;
    }
    s = playStep(world, s, inputs).state;
  }
}

describe("the AI's input", () => {
  // The widest aim spread, so unclamped aims would often go past length 1.
  const wild = { ...AI_PRESETS.easy, aim: 2 };
  const pairs = [
    { a: AI_PRESETS.hard, b: AI_PRESETS.medium },
    { a: AI_PRESETS.easy, b: wild },
    { a: wild, b: AI_PRESETS.hard },
  ];

  it.each([1, 2, 3, 4, 5, 6])("never moves faster than a human can (seed %i)", (seed) => {
    let longest = 0;
    watch(pairs[seed % pairs.length]!, seed, 40, (_, input) => {
      longest = Math.max(longest, Math.hypot(input.move.x, input.move.y));
    });
    expect(longest).toBeGreaterThan(0.5);
    expect(longest).toBeLessThanOrEqual(1 + 1e-12);
  });

  it.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])(
    "never plans a contact it can't swing at in time (seed %i)",
    (seed) => {
      // With perfect timing, a plan swings exactly SWING_TIME before its contact.
      const exact = (p: AiPreset) => ({ ...p, timing: 0 });
      const pair = pairs[seed % pairs.length]!;
      const presets = { a: exact(pair.a), b: exact(pair.b) };
      let plans = 0;
      const last: Record<string, unknown> = {};
      watch(presets, seed, 40, (view, _, memory) => {
        const swingAt = memory.plan?.swingAt ?? null;
        if (swingAt === last[view.me.id]) return;
        last[view.me.id] = swingAt;
        if (swingAt === null) return;
        plans++;
        expect(swingAt).toBeGreaterThanOrEqual(view.sim.time - 1e-9);
      });
      expect(plans).toBeGreaterThan(3);
    },
  );
});

describe("a swing it judges too late", () => {
  it("is made at once, not given up", () => {
    // Its timing is so bad that it often thinks it should have swung already.
    const wild = { ...AI_PRESETS.medium, timing: 0.4 };
    let at: number | null = null;
    /** How far in the past each new plan's swing is, when it's made. */
    const late: number[] = [];
    watch({ a: wild, b: AI_PRESETS.hard }, 1, 240, ({ me, sim }, _, { plan }) => {
      if (me.id !== "a" || !plan || plan.swingAt === at) return;
      at = plan.swingAt;
      if (at !== null && !me.serve) late.push(sim.time - at);
    });
    expect(late.filter((l) => l === 0).length).toBeGreaterThan(0);
    expect(Math.max(...late)).toBe(0);
  });
});

describe("weighing up strokes", () => {
  // As many strokes to weigh up as the AI ever has. One of them doesn't drive or
  // boast: a drive often settles it before the rest are tried.
  const keen = { ...AI_PRESETS.hard, ambition: 1, craft: 1, drive: 1, boast: 1 };
  const presets = { a: keen, b: { ...keen, drive: 0, boast: 0 } };

  it.each([1, 2, 3, 4])("spreads its forecasts over several steps (seed %i)", (seed) => {
    // Each sim step looks up the grid, so this counts the work without a clock.
    let looks = 0;
    const counting = {
      ...world,
      get grid() {
        looks++;
        return world.grid;
      },
    };
    let most = 0;
    let forecasting = 0;
    watch(
      presets,
      seed,
      120,
      (_, __, memory) => {
        most = Math.max(most, looks);
        looks = 0;
        if (memory.plan?.choosing?.flight) forecasting++;
      },
      counting,
    );
    expect(forecasting).toBeGreaterThan(50);
    // Planning follows the ball for up to 4 s, and again to see if it hits the
    // body: 960 steps each. Any forecasts on top of that would be more.
    expect(most).toBeLessThan(2 * 960);
  });

  it.each([1, 2, 3, 4])("always has its stroke ready by contact (seed %i)", (seed) => {
    let contacts = 0;
    watch(presets, seed, 60, ({ me, sim }, _, memory) => {
      const { swing } = me;
      if (!swing || swing.serve || swing.contact || !memory.plan) return;
      if (sim.time + 2 * STEP < swing.start + SWING_TIME) return;
      contacts++;
      expect(memory.plan.choosing).toBeNull();
      expect(me.shot).toBe(memory.plan.stroke.shot);
    });
    expect(contacts).toBeGreaterThan(3);
  });
});
