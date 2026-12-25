import { describe, expect, it } from "vitest";
import { standardCourt as court } from "../court/standard.ts";
import type { Side } from "../court/types.ts";
import { IDLE, type ShotType } from "../input/input.ts";
import { rally, startRally, type RallyOutcome, type RallyState } from "../rules/rally.ts";
import type { BallState } from "../sim/ball.ts";
import type { SimEvent } from "../sim/events.ts";
import { hit, racketImpact } from "../sim/racket.ts";
import { length, sub, vec, ZERO, type Vec3 } from "../sim/vec.ts";
import { createWorld, initialState, predict } from "../sim/world.ts";
import {
  aimAt,
  boastSpots,
  dedansTarget,
  heightAt,
  planShot,
  shotTarget,
  SHOT_STYLES,
  steadySwingFor,
  swingFor,
  turnLeft,
  type Swing,
} from "./shot.ts";
import { grade } from "./timing.ts";

const world = createWorld(court);
const p = world.ball;
const hl = court.floor.length / 2;
const hw = court.floor.width / 2;

/** A ball coming back towards a player at the service end. */
const incoming = { position: vec(1, 0.9, -9), velocity: vec(0.5, 1, -8), spin: vec(-60, 0, 0) };

function landing(plan: ReturnType<typeof planShot>, ball = incoming): Vec3 {
  const struck = racketImpact(p, ball, plan.racket);
  const { events } = predict(world, initialState(struck), 4);
  const bounce = events.find((e) => e.type === "floorBounce" || e.type === "wallHit");
  return bounce!.position;
}

describe("swingFor", () => {
  it("finds a swing that sends the ball where asked", () => {
    const want = vec(-2, 4, 20);
    for (const brush of [-2, 0, 5]) {
      const swing = swingFor(p, incoming, want, brush);
      const out = racketImpact(p, incoming, { ...swing, player: "", timing: 1 });
      expect(length(sub(out.velocity, want))).toBeLessThan(0.05);
    }
  });

  it("cuts under the ball for backspin", () => {
    const swing = swingFor(p, incoming, vec(0, 3, 18), 5);
    const out = racketImpact(p, incoming, { ...swing, player: "", timing: 1 });
    // Travelling +z, spin about -x is backspin.
    expect(out.spin.x).toBeLessThan(-50);
  });
});

describe("steadySwingFor", () => {
  const off = (ball: BallState, want: Vec3, swing: Swing) =>
    length(sub(racketImpact(p, ball, { ...swing, player: "", timing: 1 }).velocity, want));

  it("sends a fast ball where asked, where swingFor sends it anywhere", () => {
    const want = vec(0, 6, 17);
    for (const speed of [16, 18, 20, 24]) {
      const ball = { ...incoming, velocity: vec(1, 0, -speed) };
      expect(off(ball, want, swingFor(p, ball, want, 5))).toBeGreaterThan(1);
      expect(off(ball, want, steadySwingFor(p, ball, want, 5))).toBeLessThan(0.05);
    }
  });

  it("is the same swing for a ball that isn't fast", () => {
    for (const speed of [2, 6, 10, 13]) {
      const ball = { ...incoming, velocity: vec(1, 0, -speed) };
      const want = vec(0, 6, 17);
      expect(steadySwingFor(p, ball, want, 5)).toEqual(swingFor(p, ball, want, 5));
    }
  });
});

describe("planShot", () => {
  const perfect = grade(0, false);

  it.each(["drive", "cut", "lob"] as const)("lands a perfect %s near its target", (type) => {
    const plan = planShot(world, "a", type, incoming, "service", IDLE.move, perfect);
    const at = landing(plan);
    expect(Math.hypot(at.x - plan.target.x, at.z - plan.target.z)).toBeLessThan(1);
    expect(plan.target.z).toBeGreaterThan(hl - 4);
  });

  it("sends a boast off a side wall first", () => {
    const ball = { ...incoming, position: vec(-1, 0.9, -9) };
    const plan = planShot(world, "a", "boast", ball, "service", IDLE.move, perfect);
    const struck = racketImpact(p, ball, plan.racket);
    const { events } = predict(world, initialState(struck), 4);
    expect(events[0]).toMatchObject({ type: "wallHit", surface: "mainWall" });
  });

  it("aims shorter, deeper and sideways with the move input", () => {
    const target = (x: number, y: number) =>
      planShot(world, "a", "cut", incoming, "service", { x, y }, perfect).target;
    expect(target(0, -1).z).toBeLessThan(target(0, 0).z - 4);
    expect(target(0, 1).z).toBeGreaterThan(target(0, 0).z);
    // Facing +z, the striker's right is -x.
    expect(target(1, 0).x).toBeLessThan(-2);
  });

  it("aims at the far end from the hazard end too", () => {
    const ball = { position: vec(0, 1, 9), velocity: vec(0, 0, 6), spin: ZERO };
    const plan = planShot(world, "a", "cut", ball, "hazard", IDLE.move, perfect);
    expect(plan.target.z).toBeLessThan(-hl + 4);
    expect(landing(plan, ball).z).toBeLessThan(-hl + 4);
  });

  it("pulls an early forehand left and pushes a late one right", () => {
    const x = (error: number) =>
      landing(planShot(world, "a", "cut", incoming, "service", IDLE.move, grade(error, false))).x;
    // Facing +z, the striker's left is +x.
    expect(x(0.12)).toBeGreaterThan(x(0) + 1);
    expect(x(-0.12)).toBeLessThan(x(0) - 1);
  });

  it("loses pace the worse the timing", () => {
    const speed = (error: number) => {
      const plan = planShot(
        world,
        "a",
        "drive",
        incoming,
        "service",
        IDLE.move,
        grade(error, false),
      );
      return length(racketImpact(p, incoming, plan.racket).velocity);
    };
    expect(speed(0.06)).toBeLessThan(speed(0));
    expect(speed(0.14)).toBeLessThan(speed(0.06));
  });
});

describe("shots over the net and under the ceiling", () => {
  const perfect = grade(0, false);
  const DISTANCES = [1, 2, 4, 6, 8, 10, 12, 14];
  const HEIGHTS = [0.2, 0.5, 0.8, 1.1, 1.5];

  /** Balls coming back at a player, at every distance from the net, height and place across. */
  function balls(end: Side): BallState[] {
    const back = end === "service" ? -1 : 1;
    return DISTANCES.flatMap((d) =>
      HEIGHTS.flatMap((y) =>
        [-3.5, -1.5, 0, 1.5, 3.5].map((x) => ({
          position: vec(x, y, back * d),
          velocity: vec(0, 1, back * 6),
          spin: ZERO,
        })),
      ),
    );
  }

  /** What the struck ball first touches: "over" is anything past the net but out of court. */
  function flies(ball: BallState, swing: Swing, quality = 1): "over" | "net" | "out" | "short" {
    const struck = racketImpact(p, ball, { ...swing, player: "a", timing: quality });
    const { events } = predict(world, initialState(struck), 3);
    const first = events.find((e) => e.type !== "netCrossed");
    if (first?.type === "netHit") return "net";
    if (first?.type === "outOfCourt") return "out";
    return first && first.position.z * ball.position.z > 0 ? "short" : "over";
  }

  /** The stroke straight at the target, whatever is in the way. */
  function straight(
    type: Exclude<ShotType, "boast">,
    ball: BallState,
    end: Side,
    aim = IDLE.move,
  ): Swing {
    const style = SHOT_STYLES[type];
    const target = shotTarget(world, type, end, aim);
    const fixed =
      style.elevation === undefined
        ? { speed: style.speed! }
        : { elevation: (style.elevation * Math.PI) / 180 };
    let spin = ball.spin;
    let swing: Swing;
    for (let i = 0; i < 2; i++) {
      swing = swingFor(p, ball, aimAt(p, ball.position, target, spin, fixed), style.brush);
      spin = racketImpact(p, ball, { ...swing, player: "a", timing: 1 }).spin;
    }
    return swing!;
  }

  function same(a: Swing, b: Swing): void {
    expect(length(sub(a.normal, b.normal))).toBe(0);
    expect(length(sub(a.velocity, b.velocity))).toBe(0);
  }

  const plan = (type: ShotType, ball: BallState, end: Side, timing = perfect, aim = IDLE.move) =>
    planShot(world, "a", type, ball, end, aim, timing).racket;

  const ENDS = ["service", "hazard"] as const;

  it.each(ENDS)("gets every perfect cut and lob from the %s end over and in court", (end) => {
    for (const type of ["cut", "lob"] as const)
      for (const ball of balls(end)) {
        const { x, y, z } = ball.position;
        const what = `${type} from ${String(x)}, ${String(y)}, ${String(z)}`;
        expect(`${what}: ${flies(ball, plan(type, ball, end))}`).toBe(`${what}: over`);
      }
  });

  it.each(ENDS)("doesn't touch a cut or lob from the %s end that already cleared", (end) => {
    for (const type of ["cut", "lob"] as const) {
      const cleared = balls(end).filter((b) => flies(b, straight(type, b, end)) === "over");
      expect(cleared.length).toBeGreaterThan(100);
      expect(cleared.length).toBeLessThan(balls(end).length);
      for (const ball of cleared) same(plan(type, ball, end), straight(type, ball, end));
    }
  });

  it.each(ENDS)("leaves drives from the %s end alone, so low, close ones hit the net", (end) => {
    for (const ball of balls(end)) same(plan("drive", ball, end), straight("drive", ball, end));
    const low = balls(end).filter((b) => b.position.y <= 0.5 && Math.abs(b.position.z) <= 4);
    for (const ball of low) expect(flies(ball, plan("drive", ball, end))).toBe("net");
  });

  describe("a drive aimed deep from the hazard end", () => {
    const DEEP = { x: 0, y: 1 };
    /** Whether it goes into the Dedans, struck `error` seconds early. */
    const goesIn = (ball: BallState, error = 0, aim = DEEP) => {
      const timing = grade(error, false);
      const racket = plan("drive", ball, "hazard", timing, aim);
      const struck = racketImpact(p, ball, racket);
      return predict(world, initialState(struck), 3).state.captured === "dedans";
    };
    const comfortable = balls("hazard").filter(
      (b) => b.position.y >= 0.8 && b.position.y <= 1.5 && Math.abs(b.position.z) >= 6,
    );

    it("goes into the Dedans, well timed and at a comfortable height", () => {
      expect(comfortable.length).toBeGreaterThan(50);
      for (const aim of [DEEP, { x: 0.7, y: 0.7 }, { x: -0.7, y: 0.7 }])
        for (const ball of comfortable) {
          const { x, y, z } = ball.position;
          const what = `aim ${String(aim.x)} from ${String(x)}, ${String(y)}, ${String(z)}`;
          expect(`${what}: ${String(goesIn(ball, 0, aim))}`).toBe(`${what}: true`);
        }
    });

    it("stays hard and low", () => {
      for (const ball of comfortable) {
        const struck = racketImpact(p, ball, plan("drive", ball, "hazard", perfect, DEEP));
        expect(length(struck.velocity)).toBeCloseTo(SHOT_STYLES.drive.speed!, 0);
        const { path } = predict(world, initialState(struck), 0.8);
        // A lob from the same places goes far higher.
        const top = Math.max(...path.map((at) => at.y));
        expect(top).toBeLessThan(4.5);
        const lob = racketImpact(p, ball, plan("lob", ball, "hazard", perfect, DEEP));
        const high = predict(world, initialState(lob), 1.5).path.map((at) => at.y);
        expect(Math.max(...high)).toBeGreaterThan(1.5 * top);
      }
    });

    it("misses when it's mistimed", () => {
      const far = comfortable.filter((b) => b.position.z >= 8);
      for (const error of [0.08, -0.08, 0.13, -0.13])
        for (const ball of far) expect(goesIn(ball, error)).toBe(false);
    });

    it("still hits the net wherever it would have before", () => {
      const netted = balls("hazard").filter(
        (b) => flies(b, straight("drive", b, "hazard", DEEP)) === "net",
      );
      expect(netted.length).toBeGreaterThan(20);
      for (const ball of netted)
        expect(flies(ball, plan("drive", ball, "hazard", perfect, DEEP))).toBe("net");
    });

    it("leaves drives with any other aim, and from the service end, as they were", () => {
      expect(dedansTarget(world, "hazard", { x: 0, y: 0.49 })).toBeNull();
      expect(dedansTarget(world, "service", DEEP)).toBeNull();
      for (const y of [0.49, 0.2, 0, -0.5, -1])
        for (const x of [0, 0.7])
          for (const ball of balls("hazard"))
            same(
              plan("drive", ball, "hazard", perfect, { x, y }),
              straight("drive", ball, "hazard", { x, y }),
            );
      for (const ball of balls("service"))
        same(
          plan("drive", ball, "service", perfect, DEEP),
          straight("drive", ball, "service", DEEP),
        );
    });

    it("is aimed low in the opening and inside its sides", () => {
      const { u0, u1, y0, y1 } = court.openings.find((o) => o.id === "dedans")!.rect;
      for (const x of [-0.85, 0, 0.85]) {
        const at = dedansTarget(world, "hazard", { x, y: 0.5 })!;
        expect(at.z).toBe(-hl);
        expect(at.x).toBeGreaterThan(u0 + p.radius);
        expect(at.x).toBeLessThan(u1 - p.radius);
        expect(at.y).toBeGreaterThan(y0 + p.radius);
        expect(at.y).toBeLessThan((y0 + y1) / 2);
      }
    });
  });

  describe("against a fast ball", () => {
    const AIMS = [
      IDLE.move,
      { x: 0, y: 1 },
      { x: 0, y: -1 },
      { x: 0.7, y: 0.7 },
      { x: -0.7, y: 0 },
    ];
    /** Balls volleyed at `speed`, dropping, flat and rising, straight and across, spinning or not. */
    function volleys(end: Side, speed: number): BallState[] {
      const back = end === "service" ? -1 : 1;
      return [2, 8, 14].flatMap((d) =>
        [0.3, 1.5].flatMap((y) =>
          [-3.5, 1].flatMap((x) =>
            [-0.25, 0.25].flatMap((up) =>
              [0, 200].map((spin) => ({
                position: vec(x, y, back * d),
                velocity: vec(speed * up, speed * up, back * speed),
                // Topspin, as a drive has.
                spin: vec(back * spin, 0, 0),
              })),
            ),
          ),
        ),
      );
    }

    it.each(ENDS)("gets every perfect cut and lob from the %s end over and in court", (end) => {
      for (const type of ["cut", "lob"] as const)
        for (const speed of [15, 20])
          for (const aim of AIMS)
            for (const ball of volleys(end, speed)) {
              const { position: at, velocity: v, spin } = ball;
              const what = JSON.stringify({ type, at, v, spin, aim });
              const flight = flies(ball, plan(type, ball, end, perfect, aim));
              expect(`${what}: ${flight}`).toBe(`${what}: over`);
            }
    });

    it.each(ENDS)("gets drives from the %s end over, but not low, close ones", (end) => {
      const drives = (low: boolean) =>
        volleys(end, 24).filter(
          ({ position: at }) => at.y < 0.5 === low && Math.abs(at.z) < 4 === low,
        );
      for (const ball of drives(true)) expect(flies(ball, plan("drive", ball, end))).toBe("net");
      for (const ball of drives(false)) expect(flies(ball, plan("drive", ball, end))).toBe("over");
    });

    it("keeps nearly every cut with good timing in court", () => {
      let lost = 0;
      const all = ENDS.flatMap((end) => volleys(end, 18).map((ball) => ({ end, ball })));
      for (const { end, ball } of all)
        for (const error of [0.08, -0.08]) {
          const racket = plan("cut", ball, end, grade(error, false));
          if (flies(ball, racket, racket.timing) !== "over") lost++;
        }
      expect(lost / (2 * all.length)).toBeLessThan(0.05);
    });

    /** The share of shots lost when `error` seconds out, from low volleys that leave little room. */
    const lostAt = (type: "cut" | "lob", speed: number, error: number) => {
      const all = ENDS.flatMap((end) =>
        volleys(end, speed)
          .filter((ball) => ball.position.y < 0.5)
          .map((ball) => ({ end, ball })),
      );
      const lost = all.flatMap(({ end, ball }) =>
        [error, -error].filter((e) => {
          const racket = plan(type, ball, end, grade(e, false));
          return flies(ball, racket, racket.timing) !== "over";
        }),
      );
      return lost.length / (2 * all.length);
    };

    it("loses a cut or lob with poor timing only for the timing", () => {
      for (const type of ["cut", "lob"] as const) {
        expect(lostAt(type, 18, 0.12)).toBeLessThan(0.1);
        expect(lostAt(type, 18, 0.14)).toBeLessThan(0.1);
        // The worst timing still costs some rests, and more off a faster ball.
        expect(lostAt(type, 18, 0.16)).toBeGreaterThan(0.02);
        expect(lostAt(type, 22, 0.16)).toBeGreaterThan(0.1);
        expect(lostAt(type, 22, 0.16)).toBeLessThan(0.25);
      }
    });

    it("leaves shots of slower balls as they were", () => {
      const count = (type: "drive" | "cut" | "lob", speed: number) => {
        const cleared = ENDS.flatMap((end) => volleys(end, speed).map((ball) => ({ end, ball })))
          // Cuts and lobs that don't clear are corrected (242), as are cuts near the net.
          .filter(({ ball }) => Math.abs(ball.position.z) >= 5)
          .filter(
            ({ end, ball }) =>
              type === "drive" || flies(ball, straight(type, ball, end)) === "over",
          );
        for (const { end, ball } of cleared) same(plan(type, ball, end), straight(type, ball, end));
        return cleared.length;
      };
      expect(count("drive", 18)).toBeGreaterThan(30);
      expect(count("lob", 10)).toBeGreaterThan(10);
      expect(count("cut", 12)).toBeGreaterThan(30);
    });
  });

  it("still lets a badly timed cut go into the net", () => {
    const ball = { position: vec(0, 0.2, -4), velocity: vec(0, 1, -6), spin: ZERO };
    expect(flies(ball, plan("cut", ball, "service"))).toBe("over");
    const late = plan("cut", ball, "service", grade(-0.16, false));
    expect(flies(ball, late, late.timing)).toBe("net");
  });
});

describe("turnLeft", () => {
  it("turns towards the left facing down the court, keeping the height and length", () => {
    // Facing +z, the left is +x.
    const v = turnLeft(vec(0, 2, 1), Math.PI / 2);
    expect(v.x).toBeCloseTo(1);
    expect(v.y).toBe(2);
    expect(v.z).toBeCloseTo(0);
    const w = turnLeft(vec(3, -1, 4), 0.7);
    expect(Math.hypot(w.x, w.z)).toBeCloseTo(5);
    expect(turnLeft(vec(3, -1, 4), -0.7).x).toBeLessThan(3);
  });
});

describe("heightAt", () => {
  const ball = { position: vec(0, 1, 0), velocity: vec(0, 0, 10), spin: ZERO };

  it("starts at the ball's height and falls, a little faster than in a vacuum for drag", () => {
    expect(heightAt(p, ball, 0)).toBeCloseTo(1);
    const at = (d: number) => heightAt(p, ball, d);
    expect(at(2)).toBeLessThan(at(1));
    const vacuum = 1 - (p.gravity * 2 ** 2) / (2 * 10 ** 2);
    expect(at(2)).toBeLessThan(vacuum);
    expect(at(2)).toBeGreaterThan(vacuum - 0.05);
  });

  it("goes below the floor by however far the ball falls short", () => {
    const slow = { position: vec(0, 0.5, 0), velocity: vec(0, 0, 2), spin: ZERO };
    // In a vacuum it would land about 0.6 m away.
    const h = heightAt(p, slow, 5);
    expect(h).toBeLessThan(p.radius - 4.3);
    expect(h).toBeGreaterThan(p.radius - 4.6);
  });
});

describe("SHOT_STYLES", () => {
  it("fixes either the speed or the elevation of each shot, not both", () => {
    for (const s of Object.values(SHOT_STYLES))
      expect((s.speed === undefined) !== (s.elevation === undefined)).toBe(true);
  });

  it("drives hardest with topspin, cuts with backspin, and lofts the lob", () => {
    const { drive, cut, lob, boast } = SHOT_STYLES;
    expect(drive.brush).toBeLessThan(0);
    expect(cut.brush).toBeGreaterThan(0);
    expect(drive.speed!).toBeGreaterThan(Math.max(cut.speed!, boast.speed!));
    expect(lob.elevation).toBeGreaterThan(30);
  });
});

describe("shotTarget", () => {
  const target = (
    type: Parameters<typeof shotTarget>[1],
    x = 0,
    y = 0,
    end: "service" | "hazard" = "service",
  ) => shotTarget(world, type, end, { x, y });

  it.each(["drive", "cut", "lob"] as const)(
    "aims a %s on the floor its depth short of the far end wall",
    (type) => {
      for (const end of ["service", "hazard"] as const) {
        const t = target(type, 0, 0, end);
        expect(t.x).toBeCloseTo(0);
        expect(t.y).toBe(p.radius);
        expect(t.z).toBeCloseTo((end === "service" ? 1 : -1) * (hl - SHOT_STYLES[type].depth));
      }
    },
  );

  it("maps the aim to 3.5 m sideways, 1.5 m deeper and 8 m shorter", () => {
    const base = target("cut");
    expect(target("cut", 1, 0).x).toBeCloseTo(-3.5);
    expect(target("cut", 0.5, 0).x).toBeCloseTo(-1.75);
    expect(target("cut", 0, 1).z).toBeCloseTo(base.z + 1.5);
    expect(target("cut", 0, -1).z).toBeCloseTo(base.z - 8);
    // From the hazard end, the striker's right is +x.
    expect(target("cut", 1, 0, "hazard").x).toBeCloseTo(3.5);
  });

  it("keeps the target half a metre inside the walls, and past the net", () => {
    expect(target("lob", 0, 1).z).toBeCloseTo(hl - 0.5);
    const wide = shotTarget(world, "cut", "service", { x: -10, y: 0 });
    expect(wide.x).toBeCloseTo(hw - 0.5);
    const short = shotTarget(world, "cut", "service", { x: 0, y: -10 });
    expect(short.z).toBe(1);
  });
});

describe("boastSpots", () => {
  const spots = (from: Vec3, y = 0, end: Side = "service") =>
    boastSpots(world, from, end, { x: 0, y });

  it("tries the Main Wall half way to the net, then towards the net", () => {
    expect(spots(vec(-2, 1, -4))).toEqual([
      { x: -hw, z: -2 },
      { x: -hw, z: -1.5 },
      { x: -hw, z: -1 },
      { x: -hw, z: -0.5 },
    ]);
  });

  it("tries the Side Wall first from that half, also closer to the striker", () => {
    expect(spots(vec(2, 1, -8), 1).slice(0, 4)).toEqual([
      { x: hw, z: -2.5 },
      { x: hw, z: -5.25 },
      { x: -hw, z: -2.5 },
      { x: -hw, z: -2 },
    ]);
    expect(spots(vec(2, 1, 8), 0, "hazard")[0]).toEqual({ x: hw, z: 4 });
  });

  it("stays ahead of the striker and short of the net", () => {
    // Even aimed short or deep near the net.
    expect(spots(vec(2, 1, -1), -1)[0]!.z).toBeCloseTo(-0.5);
    expect(spots(vec(2, 1, -2), 1)[0]!.z).toBeCloseTo(-0.5);
  });
});

describe("boasts", () => {
  const perfect = grade(0, false);

  interface Played {
    readonly crossed: boolean;
    readonly outcome: RallyOutcome | null;
    readonly first: SimEvent;
  }

  /** Plays a boast through the sim and the rules, with nobody to return it. */
  function play(ball: BallState, end: Side, aim = IDLE.move): Played {
    const me = end === "service" ? "a" : "b";
    const { racket } = planShot(world, me, "boast", ball, end, aim, perfect);
    const struck = hit(p, initialState(ball), racket);
    const { events } = predict(world, struck.state, 4);
    // The ball came from the other player, and has dropped on this side.
    const setup = { court, server: "a", receiver: "b", playingFor: null };
    let rest: RallyState = { ...startRally(setup, me === "a" ? "b" : "a"), drop: end };
    let crossed = false;
    for (const e of [...struck.events, ...events]) {
      rest = rally(rest, e).state;
      if (rest.outcome) break;
      crossed ||= rest.crossed;
    }
    return { crossed, outcome: rest.outcome, first: events[0]! };
  }

  const ball = (x: number, y: number, z: number, speed = 6): BallState => ({
    position: vec(x, y, z),
    velocity: vec(0, 1, Math.sign(z) * speed),
    spin: ZERO,
  });

  it.each([
    ["service", 6],
    ["service", 18],
    ["hazard", 6],
    ["hazard", 18],
  ] as const)("get over the net from all over the %s end, off a ball at %d m/s", (end, speed) => {
    const back = end === "service" ? -1 : 1;
    for (const y of [0, -1, 1])
      for (const d of [2, 4, 6, 8, 10, 12])
        for (const h of [0.5, 1, 1.5])
          for (const x of [-3.5, -1.5, 0, 1.5, 3.5]) {
            const { crossed, outcome, first } = play(ball(x, h, back * d, speed), end, { x: 0, y });
            const what = `aim ${String(y)} from ${String(x)}, ${String(h)}, ${String(d)}`;
            // It lays a chase or wins outright, but never loses the rest.
            const other = end === "service" ? "b" : "a";
            const lost = outcome?.kind === "point" && outcome.winner === other;
            const result = `${first.type}, ${crossed && !lost ? "over" : "lost"}`;
            expect(`${what}: ${result}`).toBe(`${what}: wallHit, over`);
          }
  });

  it("go off the nearer wall, or the Main Wall where the Side Wall can't work", () => {
    const wall = (b: BallState) => play(b, "service").first.surface;
    expect(wall(ball(-3, 1, -8))).toBe("mainWall");
    // Low and close to the Side Wall, it can rise from below the galleries.
    expect(wall(ball(3.5, 0.3, -4))).toBe("sideWall");
    // Any higher and it would be in a gallery or the net.
    expect(wall(ball(4, 1.2, -4))).toBe("mainWall");
  });

  it("report the point on the wall they are aimed at", () => {
    const from = ball(1, 0.9, -8);
    const { target } = planShot(world, "a", "boast", from, "service", IDLE.move, perfect);
    const { position } = play(from, "service").first;
    expect(length(sub(position, target))).toBeLessThan(0.2);
  });
});
