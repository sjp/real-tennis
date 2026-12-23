import { describe, expect, it } from "vitest";
import { chaseName } from "../court/chase.ts";
import { standardCourt as court } from "../court/standard.ts";
import { IDLE, type InputState } from "../input/input.ts";
import { SERVE_STYLES, serveSpot } from "../player/serve.ts";
import { startMatch, type MatchConfig } from "../rules/match.ts";
import { vec, ZERO } from "../sim/vec.ts";
import { createWorld, initialState, STEP } from "../sim/world.ts";
import {
  athleteOf,
  CALL_PAUSE,
  playFrom,
  playStep,
  receiveSpot,
  startPlay,
  type PlayState,
} from "./play.ts";

const world = createWorld(court);
const config: MatchConfig = { players: ["a", "b"], sets: 1, suddenDeath: false };
const labels = { a: "Player", b: "Opponent" };
const idle = { a: IDLE, b: IDLE };

/** Runs for `seconds`, with `first` on the first step and idle after. */
function run(state: PlayState, seconds: number, first: Record<string, InputState> = idle) {
  let s = state;
  const calls: string[] = [];
  for (let i = 0; i < Math.round(seconds / STEP); i++) {
    const r = playStep(world, s, i === 0 ? first : idle);
    s = r.state;
    calls.push(...r.calls.map((c) => c.id));
  }
  return { state: s, calls };
}

describe("a match", () => {
  const { state: start, calls } = startPlay(world, config, () => 0.2, labels);

  it("starts with the toss winner serving, and the receiver at the hazard end", () => {
    expect(calls).toMatchObject([{ id: "coinToss" }]);
    expect(calls[0]?.message).toContain("Player");
    expect(start.match.server).toBe("a");
    expect(athleteOf(start, "a")).toMatchObject({
      end: "service",
      serve: "ready",
      motion: { position: serveSpot(court) },
    });
    expect(athleteOf(start, "b")).toMatchObject({
      end: "hazard",
      serve: null,
      motion: { position: receiveSpot(world) },
    });
  });

  it("calls a missed service, then sets up the next after a pause", () => {
    const tossed = run(start, 3, { a: { ...IDLE, swing: true }, b: IDLE });
    expect(tossed.calls).toEqual(["faultMissed"]);
    expect(tossed.state.phase).toBe("called");
    const next = run(tossed.state, CALL_PAUSE);
    expect(next.state).toMatchObject({ phase: "play", match: { faults: 1, server: "a" } });
    expect(athleteOf(next.state, "a").serve).toBe("ready");
  });

  /** Steps with `input` for the server until the toss is over, or for 3 s. */
  function untilTossEnds(state: PlayState, input: (time: number) => InputState) {
    let s = state;
    const events: string[] = [];
    const calls: string[] = [];
    for (let i = 0; i < Math.round(3 / STEP) && athleteOf(s, "a").serve !== null; i++) {
      const r = playStep(world, s, { a: input(i * STEP), b: IDLE });
      s = r.state;
      events.push(...r.events.map((e) => e.type));
      calls.push(...r.calls.map((c) => c.id));
    }
    return { state: s, events, calls };
  }

  it("tosses inside the court from beside the Main Wall (240)", () => {
    let s = start;
    const right: InputState = { ...IDLE, move: { x: 1, y: 0 } };
    for (let i = 0; i < Math.round(4 / STEP); i++)
      s = playStep(world, s, { a: right, b: IDLE }).state;
    expect(athleteOf(s, "a").motion.position.x).toBeLessThan(-4);
    const wall = -court.floor.width / 2 + world.ball.radius;
    expect(s.sim.ball.position.x).toBeGreaterThan(wall);
    const { events, calls } = untilTossEnds(s, (t) => ({ ...right, swing: t === 0 }));
    expect(events).toEqual(["floorBounce"]);
    expect(calls).toEqual(["faultMissed"]);
  });

  it("always ends a toss the server runs about under, even into the ball (240)", () => {
    let touched = 0;
    for (let style = 1; style <= SERVE_STYLES.length; style++)
      for (let direction = 0; direction < 16; direction++)
        for (const delay of [0, 0.1, 0.2, 0.3]) {
          const angle = (direction * Math.PI) / 8;
          const move = { x: Math.sin(angle), y: Math.cos(angle) };
          const chosen = playStep(world, start, { a: { ...IDLE, select: style }, b: IDLE }).state;
          const { state, events, calls } = untilTossEnds(chosen, (t) => ({
            ...IDLE,
            swing: t === 0,
            sprint: true,
            move: t >= delay ? move : IDLE.move,
          }));
          if (events.includes("playerHit")) touched++;
          expect({ style, direction, delay, calls }).toEqual({
            style,
            direction,
            delay,
            calls: ["faultMissed"],
          });
          expect(state.phase).toBe("called");
        }
    expect(touched).toBeGreaterThan(0);
  });

  it("changes ends after a chase with a player on forty", () => {
    const call = chaseName(court, { side: "service", distance: 3 });
    const called: PlayState = {
      ...start,
      phase: "called",
      since: start.sim.time,
      match: { ...start.match, points: { a: 3, b: 0 } },
      rally: { ...start.rally, outcome: { kind: "chase", call, reason: "chaseLaid" } },
    };
    const { state, calls } = run(called, CALL_PAUSE + STEP);
    expect(calls).toEqual(["changeEnds", "playOff"]);
    expect(state.match.server).toBe("b");
    expect(athleteOf(state, "b")).toMatchObject({ end: "service", serve: "ready" });
    expect(athleteOf(state, "a").end).toBe("hazard");
    expect(state.rally.setup.playingFor).toEqual(call);
  });

  it("ends when the match is won", () => {
    const point: PlayState = {
      ...start,
      phase: "called",
      since: start.sim.time,
      match: { ...start.match, games: { a: 5, b: 0 }, points: { a: 3, b: 0 } },
      rally: { ...start.rally, outcome: { kind: "point", winner: "a", reason: "dedans" } },
    };
    const { state, calls } = run(point, CALL_PAUSE + STEP);
    expect(calls).toEqual(["game", "set", "match"]);
    expect(state).toMatchObject({ phase: "over", match: { winner: "a" } });
  });

  it("takes the last rest's ball out of play when the next is set up (230)", () => {
    // "b" serves, so "a", the receiver, acts first in each step.
    const { state: start } = startPlay(world, config, () => 0.9, labels);
    const spot = receiveSpot(world);
    // The last rest's ball, still rolling near where the receiver waits.
    const rolling = initialState(
      {
        position: vec(spot.x + 0.3, world.ball.radius, spot.z),
        velocity: vec(-0.5, 0, 0),
        spin: ZERO,
      },
      start.sim.time,
    );
    const called: PlayState = {
      ...start,
      sim: rolling,
      athletes: start.athletes.map((a) => ({
        ...a,
        serve: null,
      })) as unknown as PlayState["athletes"],
      phase: "called",
      // The next step sets up the new rest.
      since: start.sim.time - CALL_PAUSE,
      rally: { ...start.rally, outcome: { kind: "point", winner: "a", reason: "dedans" } },
    };
    let s = playStep(world, called, idle).state;
    expect(s.phase).toBe("play");
    expect(s.sim.live).toBe(false);
    for (let i = 0; i < 30; i++) {
      const r = playStep(world, s, idle, ["a"]);
      expect(r.events.filter((e) => e.type === "racketHit")).toEqual([]);
      s = r.state;
    }
    expect(s.rally.striker).toBeNull();
  });
});

describe("playFrom", () => {
  it("sets up the next rest from any point in a match", () => {
    const call = chaseName(court, { side: "hazard", distance: 2 });
    const match = {
      ...startMatch(court, config, "b"),
      games: { a: 2, b: 3 },
      points: { a: 1, b: 2 },
      playOff: [call],
    };
    const s = playFrom(world, match);
    expect(s).toMatchObject({ phase: "play", match });
    expect(s.athletes.map((a) => a.id)).toEqual(["a", "b"]);
    expect(athleteOf(s, "b")).toMatchObject({
      end: "service",
      serve: "ready",
      swing: null,
      struck: null,
      motion: { position: serveSpot(court) },
    });
    expect(athleteOf(s, "a")).toMatchObject({
      end: "hazard",
      serve: null,
      motion: { position: receiveSpot(world) },
    });
    expect(s.rally).toMatchObject({
      striker: null,
      outcome: null,
      setup: { server: "b", receiver: "a", playingFor: call },
    });
    // The ball is in the server's hand, out of play until the toss.
    expect(s.sim).toMatchObject({ live: false, asleep: true });
    expect(s.sim.ball.position.z).toBeLessThan(0);
  });
});
