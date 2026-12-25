import type { ChaseMark, FloorPoint, Side } from "../court/types.ts";
import { HIGH, idealOffset, LOW, serveMiss, type Athlete } from "../game/player.ts";
import { clampMove, IDLE, SHOT_TYPES, type InputState, type ShotType } from "../input/input.ts";
import { clampToEnd, forwardZ, move, standardPlayer } from "../player/movement.ts";
import { planShot } from "../player/shot.ts";
import { grade, POOR, SWING_TIME } from "../player/timing.ts";
import { rally, type PlayerId, type RallyOutcome, type RallyState } from "../rules/rally.ts";
import type { SimEvent } from "../sim/events.ts";
import { closestOnSegment } from "../sim/contact.ts";
import { hit } from "../sim/racket.ts";
import { length, sub, type Vec3 } from "../sim/vec.ts";
import {
  STEP,
  predict,
  step,
  type PlayerCapsule,
  type SimState,
  type World,
} from "../sim/world.ts";
import type { AiPreset } from "./presets.ts";

/** What the AI can see: itself, the ball and the state of the rest. */
export interface AiView {
  readonly me: Athlete;
  readonly sim: SimState;
  readonly rally: RallyState;
  /** False between rests, while the Marker's call stands. */
  readonly live: boolean;
  /** When the current rest was set up. */
  readonly since: number;
}

/** The stroke it plays: a shot type and the move input held at contact. */
interface Stroke {
  readonly shot: ShotType;
  readonly aim: InputState["move"];
}

interface Plan {
  /** Where to stand so the ball meets the racket. */
  readonly stand: FloorPoint;
  /** When to press swing, or null to let the ball go. */
  readonly swingAt: number | null;
  readonly stroke: Stroke;
  /** What it's still weighing up, before `stroke` is its choice. */
  readonly choosing: Choosing | null;
  /**
   * When the ball it plays was struck, if it has a stroke for it: it keeps
   * that choice, or goes on making it, while it replans for the same ball.
   */
  readonly chosenFor: number | null;
}

export interface AiMemory {
  /** What the ball last did, to notice when it changes course. */
  readonly seen: string;
  /** What the current plan was made from. */
  readonly planned: string;
  /** When the AI next looks again, after its reaction delay. */
  readonly lookAt: number;
  readonly plan: Plan | null;
  /** Whether it has picked its serve this rest. */
  readonly picked: boolean;
}

export const FRESH: AiMemory = { seen: "", planned: "", lookAt: 0, plan: null, picked: false };

/** How long the AI waits with the ball in hand before tossing it. */
export const SERVE_DELAY = 1.5;
/** How far ahead it predicts the ball. */
const HORIZON = 4;
const HORIZON_STEPS = Math.round(HORIZON / STEP);
/** Candidate contacts are checked every few steps. */
const SAMPLE = 4;
/** Once it has a contact after the bounce, it looks for a better one this many samples apart. */
const SKIP = 3;
const params = standardPlayer;

/** A normal variate, from `random` in [0, 1). */
export function gaussian(random: () => number): number {
  const u = 1 - random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * random());
}

function weighted(weights: readonly number[], random: () => number): number {
  let r = random() * weights.reduce((a, b) => a + b, 0);
  const i = weights.findIndex((w) => (r -= w) < 0);
  return i < 0 ? weights.length - 1 : i;
}

/** The camera-relative move input that runs towards `to`, slowing on arrival. */
function runTo(me: Athlete, to: FloorPoint, speed: number): InputState {
  const dx = to.x - me.motion.position.x;
  const dz = to.z - me.motion.position.z;
  const d = Math.hypot(dx, dz);
  if (d < 0.05) return IDLE;
  const f = forwardZ(me.end);
  // The inverse of `moveDirection`.
  const k = (Math.min(1, d / 0.6) * speed) / d;
  return { ...IDLE, move: clampMove(-dx * f * k, dz * f * k) };
}

/** How far from its end wall it waits between shots (m). ⚠ verify */
const BACK: Readonly<Record<Side, number>> = { service: 3.5, hazard: 5 };

/**
 * Where it waits between shots: the middle of its end, 5 m from the end wall at
 * the hazard end. At the service end it's nearer the wall, to guard the Dedans:
 * a drive at it is too high to reach until it's almost there (253). Defending a
 * chase of a yard or so, it waits nearer still. ⚠ verify
 */
export function basePosition(world: World, end: Side, rest: RallyState | null = null): FloorPoint {
  const chase = rest?.setup.playingFor?.mark;
  const back =
    chase?.side === "service" && end === "service"
      ? Math.min(BACK.service, Math.max(3, chase.distance + 2))
      : BACK[end];
  return { x: 0.5, z: -forwardZ(end) * (world.court.floor.length / 2 - back) };
}

/** Steps a swing takes from the press to contact, rounded up. */
const SWING_STEPS = Math.ceil(SWING_TIME / STEP - 1e-9);

/**
 * The serving contact time: when the tossed ball is best placed, at least
 * SWING_TIME away so the swing can meet it. An overarm toss passes the contact
 * height on the way up too soon for that, so this is the ball coming down.
 */
export function serveContact(world: World, me: Athlete, sim: SimState): number {
  const path = predict(world, sim, 2).path;
  let best = { cost: Infinity, i: SWING_STEPS };
  for (let i = SWING_STEPS; i < path.length; i++) {
    const cost = serveMiss(me, path[i]!);
    if (cost < best.cost) best = { cost, i };
  }
  return sim.time + best.i * STEP;
}

/** How good a decided rest is for `me`, from 0 (lost) to 1 (won). */
export function outcomeValue(
  world: World,
  outcome: RallyOutcome | null,
  me: PlayerId,
  end: Side,
): number {
  if (outcome === null) return 0.5;
  switch (outcome.kind) {
    case "point":
      return outcome.winner === me ? 1 : 0;
    case "fault":
      // Only the server can fault.
      return end === "service" ? 0.2 : 0.8;
    case "let":
    case "chaseOff":
      return 0.5;
    case "chase":
      return chaseValue(world, outcome.call.mark, end);
  }
}

/**
 * A chase laid on `end` is attacked later by whoever let it fall, so it's good
 * for them when it's long (easy to beat) and bad for the other player.
 */
function chaseValue(world: World, mark: ChaseMark, end: Side): number {
  const lines = world.court.chaseLines.filter((l) => l.side === mark.side);
  const longest = Math.max(...lines.map((l) => l.distance));
  const ease = Math.min(1, mark.distance / longest);
  return mark.side === end ? 0.2 + 0.6 * ease : 0.8 - 0.6 * ease;
}

/** How close the ball can pass the middle of the body: its capsule and the ball. */
const BODY = 0.4;
/** Steps after contact the ball is kept clear of the body. */
const MISSED = Math.round(0.3 / STEP);

/**
 * Steps predicted past the rest being decided: the last candidate can come a
 * sample after it, and is kept clear of the body for MISSED steps beyond.
 */
const TAIL = 2 * SAMPLE + MISSED;
/** How close to its spot it must be at contact to call a ball reachable. */
const ARRIVE = 0.5;
/** How far its spot can be pushed in by the walls and still give a fair swing. */
const CRAMPED = 0.4;

/**
 * Above HIGH, a ball can still be reached, only less comfortably. One going into
 * the Dedans is often this high until it's nearly there (253).
 */
const STRETCH_UP = 0.2;

/** The time (s) it wants on its spot before contact. With less, its stroke is hurried. ⚠ verify */
const SET = 0.4;
/** How much a stroke with no time to get set adds to the spread of its timing. ⚠ verify */
const HURRY = 2;
/** How far a ball can have gone past the racket before it's missed (m). ⚠ verify */
const PASSING = 1.2;
/** A contact this unlikely to be mistimed is good enough, so it looks no further. ⚠ verify */
const SURE = 0.1;

/** The spread of its swing timing when it gets to its spot `spare` seconds before contact. */
function timingSpread(preset: AiPreset, spare: number): number {
  return preset.timing * (1 + HURRY * Math.min(1, Math.max(0, 1 - spare / SET)));
}

/**
 * How likely it is to mistime a ball, as a score from 0 (never) to 2. A fast
 * ball is soon past the racket, and one with little time `left` in play can't be
 * hit late. If it's still `off` its spot at contact (m), the ball is best placed
 * sooner or later than it planned, by more the slower it crosses the floor.
 */
function mistiming(v: Vec3, off: number, left: number, spread: number): number {
  const early = Math.min(POOR, PASSING / length(v)) - off / Math.hypot(v.x, v.z);
  const late = Math.min(early, left);
  const miss = (room: number) => (room > 0 ? Math.exp(-((room / spread) ** 2) / 2) : 1);
  return miss(early) + miss(late);
}

/** The input `strike` gives to run to `stand`: a sprint while it's far. */
function runFor(me: Athlete, stand: FloorPoint, speed: number): InputState {
  const run = runTo(me, stand, speed);
  const far = Math.hypot(stand.x - me.motion.position.x, stand.z - me.motion.position.z);
  return { ...run, sprint: far > 1.5 };
}

/**
 * Where the body will be every SAMPLE steps from now, `samples` times, if it
 * runs to `stand` as `strike` does: speeding up and slowing down, and stopped
 * by the walls and the net.
 */
function runPath(
  world: World,
  me: Athlete,
  stand: FloorPoint,
  speed: number,
  samples: number,
): FloorPoint[] {
  let m = me.motion;
  const out = [m.position];
  for (let k = 0; k < samples; k++) {
    m = move(
      world.court,
      params,
      m,
      runFor({ ...me, motion: m }, stand, speed),
      me.end,
      SAMPLE * STEP,
    );
    out.push(m.position);
  }
  return out;
}

/**
 * Whether the ball on its way would hit the body as it runs along `run`
 * (from `runPath`). `path` starts now, a step apart; only its first `end`
 * points count.
 */
function inTheWay(path: readonly Vec3[], end: number, run: readonly FloorPoint[]): boolean {
  const n = Math.min(end, path.length);
  for (let i = 0; i < n; i++) {
    const p = path[i]!;
    if (p.y > params.height) continue;
    const body = run[Math.min(run.length - 1, Math.round(i / SAMPLE))]!;
    const dx = p.x - body.x;
    const dz = p.z - body.z;
    if (dx * dx + dz * dz < BODY * BODY) return true;
  }
  return false;
}

/** Whether two values hold the same data, for comparing sim states. */
function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every((k) =>
    same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
  );
}

/**
 * Whether the ball left alone hits the body: what `predict` with the capsule
 * added would say. `states` is the flight without it, a step apart; it's
 * reused while the ball is too far away to touch the body that step, or the
 * step with the body comes out the same, so only those steps are re-run.
 */
function hitsBody(
  world: World,
  states: readonly SimState[],
  capsule: PlayerCapsule,
  id: PlayerId,
): boolean {
  const reach = world.ball.radius + capsule.radius;
  let s = states[0]!;
  for (let i = 0; i < HORIZON_STEPS && s.captured === null && !s.asleep; i++) {
    // Nothing more is reported once the ball is dead.
    if (!s.live) return false;
    const known = i + 1 < states.length && s === states[i];
    if (known) {
      // Generous: the furthest the ball can get from here within a step.
      const travel = 2 * (length(s.ball.velocity) + 20) * STEP + 0.5;
      const p = s.ball.position;
      if (length(sub(p, closestOnSegment(p, capsule.a, capsule.b))) > reach + travel) {
        s = states[i + 1]!;
        continue;
      }
    }
    const r = step(world, s, [capsule]);
    if (r.events.some((e) => e.type === "playerHit" && e.player === id)) return true;
    s = known && same(r.state, states[i + 1]) ? states[i + 1]! : r.state;
  }
  return false;
}

/** Where to stand so the ball at `at` meets the racket at its ideal contact point. */
function standFor(at: Vec3, end: Side, backhand: boolean): FloorPoint {
  const o = idealOffset(end, backhand);
  return { x: at.x - o.x, z: at.z - o.z };
}

/** How long a forecast follows the struck ball. */
const FORECAST = 3;
const FORECAST_STEPS = Math.round(FORECAST / STEP);
/** A perfectly timed stroke, as it pictures its own. */
const CLEAN = grade(0, false);

/**
 * Steps of a struck ball's flight forecast in one step of play. A stroke is at
 * least SWING_TIME away when it's planned, 60 steps, and each forecast takes
 * at most three: one to plan the shot and two to fly it. So there's time for
 * 19, and `strokesToTry` never gives more than 15.
 */
const FORECAST_SLICE = FORECAST_STEPS / 2;

/** Strokes to weigh up together. */
interface Option {
  readonly strokes: readonly Stroke[];
  /** Only played if its best forecast is worth this (0 to 1); or else the next option. */
  readonly worth: number;
}

/** A forecast part way through: the ball as struck, and the rest so far. */
interface Flight {
  readonly sim: SimState;
  readonly rest: RallyState;
  readonly steps: number;
}

/**
 * A stroke being chosen, a little each step: all the forecasts at once would
 * take longer than a frame (251).
 */
interface Choosing {
  readonly me: Athlete;
  /** The ball and the rest at contact, before the stroke. */
  readonly at: SimState;
  readonly rest: RallyState;
  /** What's left to weigh up, from stroke `next` of the first. */
  readonly options: readonly Option[];
  readonly next: number;
  readonly best: { readonly stroke: Stroke; readonly value: number } | null;
  /** The forecast for stroke `next`, once it's begun. */
  readonly flight: Flight | null;
  /** How far its aim will be off. */
  readonly spread: InputState["move"];
}

/** The stroke as it comes off its hand: the aim off by `spread`. */
function aimed({ shot, aim }: Stroke, spread: InputState["move"]): Stroke {
  return { shot, aim: clampMove(aim.x + spread.x, aim.y + spread.y) };
}

/** The ball just after `me` strikes it in `at` cleanly with `stroke`. */
function begin(world: World, { me, at, rest }: Choosing, stroke: Stroke): Flight {
  const racket = planShot(world, me.id, stroke.shot, at.ball, me.end, stroke.aim, CLEAN).racket;
  const struck = hit(world.ball, at, racket);
  return {
    sim: struck.state,
    rest: struck.events.reduce((r, e) => rally(r, e).state, rest),
    steps: 0,
  };
}

/** Flies the ball on by up to FORECAST_SLICE, with nobody touching it. */
function fly(world: World, flight: Flight): { readonly flight: Flight; readonly done: boolean } {
  let { sim, rest, steps } = flight;
  const over = () =>
    steps >= FORECAST_STEPS || rest.outcome !== null || sim.captured !== null || sim.asleep;
  for (let i = 0; i < FORECAST_SLICE && !over(); i++) {
    const next = step(world, sim);
    sim = next.state;
    for (const e of next.events) rest = rally(rest, e).state;
    steps++;
  }
  return { flight: { sim, rest, steps }, done: over() };
}

/**
 * Goes on choosing the plan's stroke, by one shot planned or one slice of its
 * flight. The best stroke is the one whose forecast is worth most: what the
 * rules engine says happens if it's struck cleanly and nobody touches it after.
 */
function choose(world: World, plan: Plan): Plan {
  const c = plan.choosing;
  if (!c) return plan;
  const { strokes, worth } = c.options[0]!;
  const stroke = strokes[c.next]!;
  const chosen = (s: Stroke): Plan => ({ ...plan, stroke: aimed(s, c.spread), choosing: null });
  // Nothing to compare it with.
  if (worth === 0 && strokes.length === 1) return chosen(stroke);
  if (!c.flight) return { ...plan, choosing: { ...c, flight: begin(world, c, stroke) } };
  const { flight, done } = fly(world, c.flight);
  if (!done) return { ...plan, choosing: { ...c, flight } };
  const value = outcomeValue(world, flight.rest.outcome, c.me.id, c.me.end);
  const best = !c.best || value > c.best.value ? { stroke, value } : c.best;
  if (value === 1) return chosen(stroke);
  if (c.next + 1 < strokes.length)
    return { ...plan, choosing: { ...c, next: c.next + 1, best, flight: null } };
  if (best.value >= worth) return chosen(best.stroke);
  const options = c.options.slice(1);
  return { ...plan, choosing: { ...c, options, next: 0, best: null, flight: null } };
}

/** Every combination of a shot with aims across (`xs`) and along (`ys`) the court. */
function strokesOf(shot: ShotType, xs: readonly number[], ys: readonly number[]): Stroke[] {
  return xs.flatMap((x) => ys.map((y) => ({ shot, aim: { x, y } })));
}

/**
 * Strokes that can win outright through an opening on the far side, for each
 * end: lobs into the Dedans from the hazard end, and into the Grille or the
 * Winning Gallery from the service end. Searched offline over contacts across
 * each end; which, if any, works from here is up to its forecast. ⚠ verify
 */
const OPENINGS: Readonly<Record<Side, readonly Stroke[]>> = {
  hazard: strokesOf("lob", [0, 0.5, -0.5], [0.2, 0.05]),
  service: [...strokesOf("lob", [1], [0.3, 0.1]), ...strokesOf("lob", [-1], [-0.8])],
};

/**
 * Aims along the court for a cut from the hazard end that lays a short chase,
 * about a metre from the Dedans wall. Searched offline like OPENINGS. ⚠ verify
 */
const SHORT_CHASE = [-0.35, -0.2];

/**
 * Aims along the court to try, shortest chase first, when attacking a chase:
 * from the hazard end towards the Dedans wall, and from the service end
 * towards the Service Line or beyond it. ⚠ verify
 */
const BEAT_CHASE: Readonly<Record<Side, readonly number[]>> = {
  hazard: [...SHORT_CHASE, 0.2],
  service: [-0.2, 0.3, 0.8],
};

/**
 * Aims along the court for a drive from each end, the harder to return first,
 * and what its forecast must be worth: from the hazard end the Dedans (252), or
 * else a short chase near its wall, and from the service end a ball that wins
 * if it's left. A low one near the net goes into it, and so is never worth
 * playing. ⚠ verify
 */
const DRIVES: Readonly<
  Record<Side, readonly { readonly ys: readonly number[]; readonly worth: number }[]>
> = {
  hazard: [
    { ys: [1], worth: 1 },
    { ys: [-0.2, 0.2], worth: 0.6 },
  ],
  service: [{ ys: [0, 0.4], worth: 1 }],
};

/**
 * Boasts are played at balls this close to the net (m), and only if the
 * forecast is worth this. From further back, one a little mistimed often
 * doesn't get over. ⚠ verify
 */
const BOAST_RANGE = 8;
const BOAST_WORTH = 0.5;

/** Aim along the court for driving back a ball its usual cut would lose. ⚠ verify */
const DRIVE_BACK = 0.2;
/** The least a stroke's forecast is worth if it doesn't lose the rest. */
const NOT_LOST = 0.05;

/**
 * The strokes to weigh up for a contact at `ball`, best kind first. The last
 * option is played whatever it's worth, so there's always a stroke.
 *
 * If it checks its usual cut, that has to be worth something too, or else it
 * drives the ball back instead, if that's better (253). A clean cut rarely loses
 * the rest now (254), except by falling worse than a chase.
 */
function strokesToTry(
  me: Athlete,
  ball: Vec3,
  rest: RallyState,
  preset: AiPreset,
  random: () => number,
): readonly Option[] {
  const options: Option[] = [];
  const usual = (strokes: readonly Stroke[]): readonly Option[] => {
    if (random() >= preset.counter) return [...options, { strokes, worth: 0 }];
    const back = strokesOf("drive", [strokes[0]!.aim.x], [DRIVE_BACK]);
    return [...options, { strokes, worth: NOT_LOST }, { strokes: [...back, ...strokes], worth: 0 }];
  };
  const chase = rest.setup.playingFor;
  const attacking = chase !== null && chase.mark.side !== me.end;
  // A change from the cut, when the ball suits it.
  if (random() < preset.drive) {
    const x = (random() - 0.5) * 1.2;
    for (const { ys, worth } of DRIVES[me.end])
      options.push({ strokes: strokesOf("drive", [x], ys), worth });
  }
  if (Math.abs(ball.z) < BOAST_RANGE && random() < preset.boast)
    options.push({ strokes: strokesOf("boast", [0], [0.8]), worth: BOAST_WORTH });
  if (chase !== null && random() < preset.craft) {
    const x = (random() - 0.5) * 1.2;
    // Defending: a Fall anywhere on the attacker's side wins (Law 9.3(b)),
    // so a safe cut, not too deep.
    if (!attacking) return usual(strokesOf("cut", [x], [random() * 0.4 - 0.1]));
    // Attacking: whichever stroke its forecast says beats the chase.
    options.push({ strokes: strokesOf("cut", [x], BEAT_CHASE[me.end]), worth: 1 });
  }
  // Going for an opening, when one of the strokes for it would go in from here.
  if (!attacking && random() < preset.ambition)
    options.push({ strokes: OPENINGS[me.end], worth: 1 });
  // From the hazard end, a cut that dies near the Dedans wall: a short chase,
  // hard to beat when they change ends.
  if (!attacking && me.end === "hazard" && random() < preset.craft) {
    const x = (random() - 0.5) * 1.2;
    return usual(strokesOf("cut", [x], SHORT_CHASE));
  }
  // A safe cut deep to the far end: a good chase, beyond the Service Line,
  // or better than the chase being played for.
  const x = (random() - 0.5) * 1.2;
  const y = attacking ? 1 : 0.4 + random() * 0.6;
  return usual(strokesOf("cut", [x], [y]));
}

/**
 * Where to wait while the ball goes by: `wanted` if the ball stays clear of
 * it, or else the nearest spot a few steps away that it can get to without
 * the ball touching it on the way.
 */
function clearSpot(
  world: World,
  me: Athlete,
  path: readonly Vec3[],
  states: readonly SimState[],
  capsule: PlayerCapsule,
  speed: number,
  wanted: FloorPoint,
): FloorPoint {
  const pos = me.motion.position;
  const samples = Math.ceil(path.length / SAMPLE);
  const still = wanted.x === pos.x && wanted.z === pos.z;
  if (
    still
      ? !hitsBody(world, states, capsule, me.id)
      : !inTheWay(path, path.length, runPath(world, me, wanted, speed, samples))
  )
    return wanted;
  const spots = [1.5, 3].flatMap((d) => [
    { x: pos.x + d, z: pos.z },
    { x: pos.x - d, z: pos.z },
    { x: pos.x, z: pos.z + d },
    { x: pos.x, z: pos.z - d },
  ]);
  const clear = spots
    .map((s) => clampToEnd(world.court, params, me.end, s))
    .find((s) => !inTheWay(path, path.length, runPath(world, me, s, speed, samples)));
  return clear ?? { x: pos.x + (pos.x > 0 ? -1.5 : 1.5), z: pos.z };
}

/**
 * Looks at the ball's flight and decides where to be and when to swing, or
 * to let it go. Candidates are checked with the rules engine, so it never
 * plans a stroke that would lose the rest (a volley before the Service
 * Penthouse, say, or reaching over the net).
 */
function makePlan(
  world: World,
  view: AiView,
  preset: AiPreset,
  random: () => number,
  capsule: PlayerCapsule,
  previous: Plan | null,
): Plan {
  const { me, sim } = view;
  const now = sim.time;
  // The flight as `predict` gives it, but stopped a little after the rest
  // is decided: nothing later changes the plan.
  const states = [sim];
  const events: SimEvent[] = [];
  // Leaving it: what the rules engine says happens if nobody touches it.
  let left = view.rally;
  let stop = HORIZON_STEPS;
  /** When it's too late to play the ball. */
  let over = HORIZON_STEPS;
  for (let i = 0, s = sim; i < stop && s.captured === null && !s.asleep; i++) {
    const r = step(world, s);
    s = r.state;
    states.push(s);
    for (const e of r.events) {
      events.push(e);
      left = rally(left, e).state;
    }
    if (left.outcome && stop === HORIZON_STEPS) {
      over = i + 1;
      stop = Math.min(stop, over + TAIL);
    }
  }
  over = Math.min(over, states.length - 1);
  const path = states.map((s) => s.ball.position);
  const f = forwardZ(me.end);
  const base = basePosition(world, me.end, view.rally);

  const pos = me.motion.position;
  const dist = (s: FloorPoint) => Math.hypot(s.x - pos.x, s.z - pos.z);
  /** The rest as it stands at contact, before the stroke. */
  type Candidate = { t: number; i: number; stand: FloorPoint; rest: RallyState };
  // The contact it's least likely to mistime. If two are as good, after the bounce.
  let target: Candidate | null = null;
  let least = Infinity;
  let sure = false;
  let judging = view.rally;
  let next = 0;
  for (let i = SAMPLE; i < path.length && !sure; i += target?.rest.drop ? SKIP * SAMPLE : SAMPLE) {
    const t = now + i * STEP;
    while (next < events.length && events[next]!.time <= t) {
      judging = rally(judging, events[next]!).state;
      next++;
    }
    if (judging.outcome) break;
    const p = path[i]!;
    if (p.y < LOW + 0.1 || p.y > HIGH + STRETCH_UP || p.z * f > 0) continue;
    const legal = !rally(judging, {
      type: "racketHit",
      player: me.id,
      time: t,
      position: p,
      surface: "racket",
    }).state.outcome;
    if (!legal) continue;
    // Too soon to swing at.
    if (t - now < SWING_TIME) continue;
    const stands = [false, true].map((b) => standFor(p, me.end, b));
    const ideal = dist(stands[0]!) <= dist(stands[1]!) + 0.5 ? stands[0]! : stands[1]!;
    // Somewhere it can stand: not too cramped by a wall or the net.
    const stand = clampToEnd(world.court, params, me.end, ideal);
    if (Math.hypot(stand.x - ideal.x, stand.z - ideal.z) > CRAMPED) continue;
    // Further than it could run flat out, so there's no need to work out its run.
    if (dist(stand) - ARRIVE > params.sprintSpeed * preset.speed * (t - now)) continue;
    const run = runPath(world, me, stand, preset.speed, Math.ceil((i + MISSED) / SAMPLE));
    // Too far to get there by contact.
    const at = (k: number) => {
      const q = run[Math.max(0, Math.min(run.length - 1, Math.floor(k / SAMPLE)))]!;
      return Math.hypot(q.x - stand.x, q.z - stand.z);
    };
    if (at(i) > ARRIVE) continue;
    // Clear of the ball until just after contact, in case of a miss.
    if (inTheWay(path, i + MISSED, run)) continue;
    const there = run.findIndex((q) => Math.hypot(q.x - stand.x, q.z - stand.z) <= ARRIVE);
    const spare = t - now - there * SAMPLE * STEP;
    const bounced = judging.drop !== null;
    const risk = Math.max(
      SURE,
      mistiming(states[i]!.ball.velocity, at(i), (over - i) * STEP, timingSpread(preset, spare)),
    );
    if (risk < least || (risk === least && bounced)) {
      least = risk;
      target = { t, i, stand, rest: judging };
    }
    sure = bounced && least === SURE;
  }

  const leave = outcomeValue(world, left.outcome, me.id, me.end);
  // Defending a chase, it weighs up every ball it can, since a ball that
  // falls worse than the chase wins it the rest.
  const chase = view.rally.setup.playingFor;
  const defending = chase !== null && chase.mark.side === me.end;
  const care = defending ? Math.max(preset.judgement, preset.craft) : preset.judgement;
  const judged = random() < care;
  if (target === null || (judged && leave > preset.keep)) {
    // Keep out of its way: the ball touching a player loses the rest.
    const stand = clearSpot(world, me, path, states, capsule, preset.speed, target ? pos : base);
    const stroke = { shot: me.shot, aim: IDLE.move };
    return { stand, swingAt: null, stroke, choosing: null, chosenFor: null };
  }

  // Misjudging the flight: more so the further ahead it is.
  const ahead = target.t - now;
  const guess = {
    x: target.stand.x + gaussian(random) * preset.noise * ahead,
    z: target.stand.z + gaussian(random) * preset.noise * ahead,
  };
  const samples = Math.ceil((target.i + MISSED) / SAMPLE);
  const run = runPath(world, me, guess, preset.speed, samples);
  const stand = inTheWay(path, target.i + MISSED, run) ? target.stand : guess;
  // A hurried stroke is harder to time.
  const there = run.findIndex((q) => Math.hypot(q.x - stand.x, q.z - stand.z) <= ARRIVE);
  const spare = there < 0 ? 0 : ahead - there * SAMPLE * STEP;
  const struck = sim.lastHitTime;
  const kept = previous?.chosenFor === struck ? previous : null;
  // Every random number is drawn now, in this order, however long it takes to
  // choose the stroke.
  const choosing: Choosing | null = kept
    ? kept.choosing
    : {
        me,
        at: states[target.i]!,
        rest: target.rest,
        options: strokesToTry(me, path[target.i]!, target.rest, preset, random),
        next: 0,
        best: null,
        flight: null,
        spread: { x: gaussian(random) * preset.aim, y: gaussian(random) * preset.aim },
      };
  return {
    stand,
    // If it's already late, it swings at once.
    swingAt: Math.max(now, target.t - SWING_TIME + gaussian(random) * timingSpread(preset, spare)),
    stroke: kept?.stroke ?? { shot: me.shot, aim: IDLE.move },
    choosing,
    chosenFor: struck,
  };
}

/** One step of the AI: the same input a human would give. */
export function aiInput(
  world: World,
  view: AiView,
  preset: AiPreset,
  memory: AiMemory,
  random: () => number,
  capsule: PlayerCapsule,
): { readonly input: InputState; readonly memory: AiMemory } {
  const { me, sim } = view;
  const now = sim.time;
  if (!view.live) return { input: IDLE, memory: FRESH };

  // Serving: pick a style, wait a moment, toss, then swing to meet it.
  if (me.serve === "ready") {
    if (!memory.picked) {
      const n = weighted(preset.serves, random) + 1;
      return { input: { ...IDLE, select: n }, memory: { ...memory, picked: true } };
    }
    return { input: { ...IDLE, swing: now - view.since >= SERVE_DELAY }, memory };
  }
  if (me.serve === "tossed") {
    let plan = memory.plan;
    if (!plan) {
      const contact = serveContact(world, me, sim);
      plan = {
        stand: me.motion.position,
        swingAt: contact - SWING_TIME + gaussian(random) * preset.timing * 0.5,
        stroke: {
          shot: me.shot,
          aim: clampMove(gaussian(random) * preset.aim, gaussian(random) * preset.aim),
        },
        choosing: null,
        chosenFor: null,
      };
    }
    return { input: strike(me, plan, now), memory: { ...memory, plan } };
  }

  // The ball in play. It looks again whenever it changes course.
  const r = view.rally;
  const seen = [sim.lastHitTime, sim.lastFloorTime, sim.lastWallTime, sim.captured].join("|");
  let m = memory;
  if (seen !== m.seen) m = { ...m, seen, lookAt: now + preset.reaction };
  const coming = r.striker !== null && r.striker !== me.id && sim.live && !sim.asleep;
  if (!coming) {
    const base = basePosition(world, me.end, r);
    return { input: runTo(me, base, preset.speed), memory: { ...m, plan: null } };
  }
  // Once swinging, it sees the stroke through.
  const swinging = me.swing !== null && !me.swing.contact;
  if (!swinging && now >= m.lookAt && m.planned !== m.seen) {
    const plan = makePlan(world, view, preset, random, capsule, m.plan);
    m = { ...m, plan, planned: m.seen };
    return { input: runFor(me, plan.stand, preset.speed), memory: m };
  }
  if (!m.plan) return { input: IDLE, memory: m };
  const plan = choose(world, m.plan);
  if (plan !== m.plan) m = { ...m, plan };
  const { shot } = plan.stroke;
  const select = plan.choosing || shot === me.shot ? null : SHOT_TYPES.indexOf(shot) + 1;
  return { input: { ...strike(me, plan, now, preset.speed), select }, memory: m };
}

/** Runs to the plan's spot, swings on time, and holds the aim through contact. */
function strike(me: Athlete, plan: Plan, now: number, speed = 1): InputState {
  if (me.swing && !me.swing.contact) {
    const contact = me.swing.start + SWING_TIME;
    // The aim is the move input at contact.
    if (now + 2 * STEP >= contact) return { ...IDLE, move: plan.stroke.aim };
    return me.serve !== null ? IDLE : runFor(me, plan.stand, speed);
  }
  if (plan.swingAt !== null && !me.swing && now >= plan.swingAt && now < plan.swingAt + 0.1)
    return { ...IDLE, swing: true };
  if (me.serve !== null) return IDLE;
  return runFor(me, plan.stand, speed);
}
