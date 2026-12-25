import { netHeightAt } from "../court/collision.ts";
import type { FloorPoint, Side } from "../court/types.ts";
import type { InputState, ShotType } from "../input/input.ts";
import { flight, type BallParams, type BallState } from "../sim/ball.ts";
import { collide } from "../sim/contact.ts";
import { racketImpact, standardRacket, type Racket, type RacketParams } from "../sim/racket.ts";
import {
  cross,
  length,
  madd,
  normalize,
  reject,
  scale,
  sub,
  vec,
  ZERO,
  type Vec3,
} from "../sim/vec.ts";
import type { World } from "../sim/world.ts";
import { forwardZ } from "./movement.ts";
import type { Timing } from "./timing.ts";

const DEG = Math.PI / 180;
const DOWN = vec(0, -1, 0);
const UP = vec(0, 1, 0);

/** A racket's face and swing, before the strike quality is known. */
export type Swing = Omit<Racket, "player" | "timing">;

/** How much of the miss each try at a swing puts right, and the most tries. */
const QUICK = { gain: 0.8, tries: 40 };
/** The same for a fast ball, where a small change of swing sends it off very differently. */
const STEADY = { gain: 0.03, tries: 350 };
/** A quick swing that sends the ball off this far (m/s) from what's wanted is no good. */
const ASTRAY = 0.1;

/** Tries swings until one sends `ball` off at `want`. `miss` is how far off (m/s) the last was. */
function seekSwing(
  p: BallParams,
  ball: BallState,
  want: Vec3,
  brush: number,
  side: number,
  params: RacketParams,
  { gain, tries }: typeof QUICK,
): { readonly swing: Swing; readonly miss: number } {
  let u = scale(sub(want, ball.velocity), 0.8);
  let swing: Swing = { normal: normalize(u), velocity: u };
  let miss = Infinity;
  for (let i = 0; i < tries; i++) {
    const normal = normalize(u);
    const t = normalize(reject(DOWN, normal));
    // The normal faces the ball, so this is left as the striker sees it.
    const left = normalize(cross(UP, normal));
    swing = { normal, velocity: madd(madd(u, t, brush), left, side) };
    const out = racketImpact(p, ball, { ...swing, player: "", timing: 1 }, params);
    const err = sub(want, out.velocity);
    miss = length(err);
    if (miss < 0.01) break;
    u = madd(u, err, gain);
  }
  return { swing, miss };
}

/**
 * Finds the swing that sends `ball` off at `want`. `brush` is how fast the
 * racket slides down its own face: positive cuts under the ball for
 * backspin, negative rolls over it for topspin. `side` slides it across the
 * face, to the striker's left when positive, for sidespin. The spin that
 * results is whatever the contact gives. Against a fast ball it can fail to
 * settle, and send the ball anywhere; see `steadySwingFor`.
 */
export function swingFor(
  p: BallParams,
  ball: BallState,
  want: Vec3,
  brush: number,
  side = 0,
  params: RacketParams = standardRacket,
): Swing {
  return seekSwing(p, ball, want, brush, side, params, QUICK).swing;
}

/** As `swingFor`, but looks again in smaller steps if that goes astray (254). */
export function steadySwingFor(p: BallParams, ball: BallState, want: Vec3, brush: number): Swing {
  const { swing, miss } = seekSwing(p, ball, want, brush, 0, standardRacket, QUICK);
  if (miss < ASTRAY) return swing;
  return seekSwing(p, ball, want, brush, 0, standardRacket, STEADY).swing;
}

/** Turns a horizontal direction towards the left by `angle` radians. */
export function turnLeft(v: Vec3, angle: number): Vec3 {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return vec(v.x * c + v.z * s, v.y, -v.x * s + v.z * c);
}

/**
 * The ball's height when it has travelled `distance` horizontally, in free
 * flight. Falling short counts as below the floor, by how far it fell short.
 */
export function heightAt(p: BallParams, ball: BallState, distance: number): number {
  const start = ball.position;
  let b = ball;
  for (let i = 0; i < 300; i++) {
    const next = flight(p, b, 1 / 60);
    const d0 = Math.hypot(b.position.x - start.x, b.position.z - start.z);
    const d1 = Math.hypot(next.position.x - start.x, next.position.z - start.z);
    if (d1 >= distance) {
      const k = (distance - d0) / (d1 - d0);
      return b.position.y + (next.position.y - b.position.y) * k;
    }
    if (next.position.y < p.radius) return p.radius - (distance - d1);
    b = next;
  }
  return -Infinity;
}

/**
 * Solves f(x) = 0 for increasing `f` on [lo, hi], clamping at the ends. It
 * uses the Illinois variant of false position, which needs few evaluations.
 */
function solve(f: (x: number) => number, lo: number, hi: number): number {
  let flo = f(lo);
  let fhi = f(hi);
  if (fhi <= 0) return hi;
  if (flo >= 0) return lo;
  let side = 0;
  for (let i = 0; i < 20; i++) {
    const x = (lo * fhi - hi * flo) / (fhi - flo);
    const fx = f(x);
    if (Math.abs(fx) < 0.005) return x;
    if (fx < 0) {
      lo = x;
      flo = fx;
      if (side === -1) fhi /= 2;
      side = -1;
    } else {
      hi = x;
      fhi = fx;
      if (side === 1) flo /= 2;
      side = 1;
    }
  }
  return (lo * fhi - hi * flo) / (fhi - flo);
}

/** A launch velocity from a speed, elevation and horizontal heading. */
export function launch(speed: number, elevation: number, heading: Vec3): Vec3 {
  const h = normalize(vec(heading.x, 0, heading.z));
  return vec(
    h.x * speed * Math.cos(elevation),
    speed * Math.sin(elevation),
    h.z * speed * Math.cos(elevation),
  );
}

/**
 * The velocity that carries a ball with `spin` from `from` through `target`.
 * Either the speed is fixed and the low trajectory is found, or the
 * elevation is fixed and the speed is found.
 */
export function aimAt(
  p: BallParams,
  from: Vec3,
  target: Vec3,
  spin: Vec3,
  fixed: { readonly speed: number } | { readonly elevation: number },
): Vec3 {
  const heading = sub(target, from);
  const distance = Math.hypot(heading.x, heading.z);
  const reach = (v: Vec3) =>
    heightAt(p, { position: from, velocity: v, spin }, distance) - target.y;
  if ("speed" in fixed) {
    const e = solve((e) => reach(launch(fixed.speed, e, heading)), -30 * DEG, 40 * DEG);
    return launch(fixed.speed, e, heading);
  }
  const s = solve((s) => reach(launch(s, fixed.elevation, heading)), 2, 40);
  return launch(s, fixed.elevation, heading);
}

interface ShotStyle {
  /** Fixed speed (m/s), or fixed elevation (degrees) with the speed found. A boast can go faster. */
  readonly speed?: number;
  readonly elevation?: number;
  readonly brush: number;
  /** For floor targets: how far short of the far end wall the ball lands. */
  readonly depth: number;
}

/** ⚠ verify, all of them: starting points to tune in play. */
export const SHOT_STYLES: Record<ShotType, ShotStyle> = {
  drive: { speed: 24, brush: -1, depth: 3 },
  cut: { speed: 18, brush: 5, depth: 2.5 },
  lob: { elevation: 50, brush: 2, depth: 1.5 },
  boast: { speed: 16, brush: 3, depth: 0 },
};

/** How far aiming sideways, deeper and shorter moves the target (m). */
const AIM_SIDEWAYS = 3.5;
const AIM_DEEPER = 1.5;
const AIM_SHORTER = 8;

/**
 * Where on the far floor a shot is aimed; for boasts, see `boastSpots`. `aim`
 * is the camera-relative move input held at contact.
 */
export function shotTarget(
  world: World,
  type: Exclude<ShotType, "boast">,
  end: Side,
  aim: InputState["move"],
): Vec3 {
  const { width, length: len } = world.court.floor;
  const hw = width / 2;
  const hl = len / 2;
  const f = forwardZ(end);
  const r = world.ball.radius;
  // The striker's right is -x when facing +z.
  const right = -f;
  const style = SHOT_STYLES[type];
  const depth = style.depth - aim.y * (aim.y > 0 ? AIM_DEEPER : AIM_SHORTER);
  const x = aim.x * right * AIM_SIDEWAYS;
  return vec(
    Math.min(hw - 0.5, Math.max(-hw + 0.5, x)),
    r,
    f * Math.min(hl - 0.5, Math.max(1, hl - depth)),
  );
}

/** How deep a drive has to be aimed (move input) to go for the Dedans. ⚠ verify */
const AIM_DEDANS = 0.5;
/**
 * How far above the Dedans's sill such a drive crosses the back wall, and how
 * far inside its sides it's kept (m). It's low in the opening, so one that
 * loses pace falls short. ⚠ verify
 */
const OVER_SILL = 0.25;
const DEDANS_INSET = 0.3;

/** Where a drive aimed deep from the hazard end goes into the Dedans, if there is one. */
export function dedansTarget(world: World, end: Side, aim: InputState["move"]): Vec3 | null {
  if (end !== "hazard" || aim.y < AIM_DEDANS) return null;
  const opening = world.court.openings.find((o) => o.id === "dedans");
  if (!opening) return null;
  const { u0, u1, y0 } = opening.rect;
  const { x } = shotTarget(world, "drive", end, aim);
  return vec(
    Math.min(u1 - DEDANS_INSET, Math.max(u0 + DEDANS_INSET, x)),
    y0 + OVER_SILL,
    (forwardZ(end) * world.court.floor.length) / 2,
  );
}

/** How far towards the net each next try at a boast moves, and where the last can be (m). */
const BOAST_FORWARD = 0.5;
const BOAST_LAST = 0.5;

/**
 * Where along the walls to try a boast, best first: the wall nearer the ball,
 * ahead of the striker and half way to the net. Off the Side Wall it has to
 * stay below the galleries and still rise over the net, which is easier close
 * to the striker, so that's next, then the Main Wall. Last, it moves along the
 * Main Wall towards the net.
 */
export function boastSpots(
  world: World,
  from: Vec3,
  end: Side,
  aim: InputState["move"],
): readonly FloorPoint[] {
  const hw = world.court.floor.width / 2;
  const f = forwardZ(end);
  const toNet = Math.abs(from.z);
  const ahead = Math.min(Math.max(1, toNet / 2) + aim.y * 1.5, toNet - BOAST_LAST);
  const z = from.z + f * Math.max(0.5, ahead);
  const spots: FloorPoint[] = [];
  if (from.x >= 0) spots.push({ x: hw, z }, { x: hw, z: (from.z + z) / 2 });
  spots.push({ x: -hw, z });
  for (let d = -f * z - BOAST_FORWARD; d >= BOAST_LAST; d -= BOAST_FORWARD)
    spots.push({ x: -hw, z: -f * d });
  return spots;
}

/** How high the wall at `at` goes before an opening, the bandeau or the Out of Court Line. */
function wallTop(world: World, at: FloorPoint): number {
  const { openings, outOfCourtHeight, penthouses } = world.court;
  if (at.x < 0) return outOfCourtHeight.main;
  const opening = openings.find(
    ({ wall, rect, post }) =>
      wall === "side" &&
      at.z > Math.min(rect.u0, post?.u0 ?? Infinity) &&
      at.z < Math.max(rect.u1, post?.u1 ?? -Infinity),
  );
  return opening ? opening.rect.y0 : penthouses.edgeHeight - penthouses.bandeauHeight;
}

interface BoastFlight {
  /** Height over the net. Falling short counts as below it, by how far it fell short. */
  readonly over: number;
  /** Where it first meets a wall, if it does. */
  readonly wall: Vec3 | null;
  /** Every wall it meets on the way is solid there, with room to spare. */
  readonly clean: boolean;
}

/** The step for flying a boast (s): coarse, as planning one flies it many times. */
const BOAST_STEP = 1 / 30;

/** Flies a boast off the walls as far as the net. */
function flyBoast(world: World, ball: BallState): BoastFlight {
  const { ball: p, court, materials } = world;
  const x = court.floor.width / 2 - p.radius;
  let b = ball;
  let wall: Vec3 | null = null;
  let clean = true;
  for (let i = 0; i < 150; i++) {
    let next = flight(p, b, BOAST_STEP);
    const side = Math.sign(next.position.x);
    const hits = Math.abs(next.position.x) > x && next.velocity.x * side > 0;
    if (hits) {
      const k = (side * x - b.position.x) / (next.position.x - b.position.x);
      next = flight(p, b, k * BOAST_STEP);
    }
    const [z0, z1] = [b.position.z, next.position.z];
    if (z0 < 0 !== z1 < 0) {
      const k = z0 / (z0 - z1);
      const at = (c: "x" | "y") => b.position[c] + (next.position[c] - b.position[c]) * k;
      return { over: at("y") - p.radius - netHeightAt(court, at("x")), wall, clean };
    }
    if (next.position.y < p.radius)
      return { over: -netHeightAt(court, next.position.x) - Math.abs(z1), wall, clean };
    if (hits) {
      wall ??= next.position;
      clean &&= next.position.y < wallTop(world, next.position) - p.radius - WALL_MARGIN;
      next = collide(p, next, vec(-side, 0, 0), materials.wall);
    }
    b = next;
  }
  return { over: -Infinity, wall, clean: false };
}

/** The speeds (m/s) to try a boast at, in order. ⚠ verify */
const BOAST_SPEEDS = [SHOT_STYLES.boast.speed!, 20, 24];
/** The room a boast leaves over the net, and below an opening or the line (m). ⚠ verify */
const BOAST_MARGIN = 0.5;
const WALL_MARGIN = 0.03;

/** Most times to plan a boast again for its new spin, and how little change (m/s) is enough. */
const BOAST_ROUNDS = 5;
const SETTLED = 0.2;

interface Boast {
  readonly velocity: Vec3;
  readonly wall: Vec3;
}

/** The boast off the wall at `spot` at `speed`, if it gets over the net. */
function boastOff(
  world: World,
  from: Vec3,
  spin: Vec3,
  spot: FloorPoint,
  speed: number,
): Boast | null {
  // Below the galleries it has to be rising, so not from above them.
  if (from.y > wallTop(world, spot)) return null;
  const heading = vec(spot.x - from.x, 0, spot.z - from.z);
  const fly = (e: number) =>
    flyBoast(world, { position: from, velocity: launch(speed, e, heading), spin });
  const e = solve((e) => fly(e).over - BOAST_MARGIN, -20 * DEG, 45 * DEG);
  const { over, wall, clean } = fly(e);
  if (!wall || !clean || over < BOAST_MARGIN / 2) return null;
  return { velocity: launch(speed, e, heading), wall };
}

export interface ShotPlan {
  /** Where it's aimed: on the floor, for a boast on the wall, or in the Dedans. */
  readonly target: Vec3;
  /** The racket, with the strike's quality applied. */
  readonly racket: Racket;
}

/** A ball this close to the net or ceiling (m) counts as touching it. */
const TOUCHING = 0.01;
/** The room a corrected shot leaves over the net and under the ceiling (m). ⚠ verify */
const NET_MARGIN = 0.1;
const CEILING_MARGIN = 0.2;
/** How far each correction moves the elevation, and how high it can go. */
const CORRECTION = 2.5 * DEG;
const MAX_ELEVATION = 75 * DEG;
const MAX_CORRECTIONS = 24;

/** How far away the net is along the ball's line, and how high the ball must be to pass it. */
function netAhead(world: World, ball: BallState): { distance: number; height: number } {
  const { position: at, velocity: v } = ball;
  const t = -at.z / v.z;
  return {
    distance: Math.hypot(v.x, v.z) * t,
    height: netHeightAt(world.court, at.x + v.x * t) + world.ball.radius,
  };
}

/** The highest a ball gets in free flight. */
function peak(p: BallParams, ball: BallState): number {
  let b = ball;
  while (b.velocity.y > 0) b = flight(p, b, 1 / 60);
  return Math.max(ball.position.y, b.position.y);
}

/** Whether a struck ball flies into the net or the ceiling, given the room to leave. */
function blocked(
  world: World,
  ball: BallState,
  overNet: number,
  underCeiling: number,
): "net" | "ceiling" | null {
  const net = netAhead(world, ball);
  if (heightAt(world.ball, ball, net.distance) < net.height + overNet) return "net";
  const ceiling = world.court.height - world.ball.radius;
  return peak(world.ball, ball) > ceiling - underCeiling ? "ceiling" : null;
}

/**
 * Plans the racket for a shot at `ball`. A cut or lob that would fly into the
 * net or the ceiling is lifted or flattened until it clears. A drive isn't:
 * driving a low ball close to the net is a mistake. One aimed deep from the
 * hazard end goes for the Dedans instead of the floor (252), but only from
 * where it would have cleared the net anyway. The aimed velocity is turned off
 * line by the timing's pull; a mishit then loses pace in `racketImpact`. Only a
 * well-timed cut copes with a fast ball (254).
 */
export function planShot(
  world: World,
  player: string,
  type: ShotType,
  ball: BallState,
  end: Side,
  aim: InputState["move"],
  timing: Timing,
): ShotPlan {
  const p = world.ball;
  const style = SHOT_STYLES[type];
  let spin = ball.spin;
  let swing: Swing;
  const timely = timing.grade === "perfect" || timing.grade === "good";
  const find = type === "cut" && timely ? steadySwingFor : swingFor;
  const swingAt = (aimed: Vec3) => {
    swing = find(p, ball, turnLeft(aimed, timing.pull), style.brush);
    spin = racketImpact(p, ball, { ...swing, player, timing: 1 }).spin;
  };
  if (type === "boast") {
    const spots = boastSpots(world, ball.position, end, aim);
    const tries = spots.flatMap((spot) => BOAST_SPEEDS.map((speed) => ({ spot, speed })));
    let target = vec(spots[0]!.x, ball.position.y, spots[0]!.z);
    // As below, the spin changes with the swing. It never goes back to a try
    // that failed, or it could swap between two for ever.
    let last = ZERO;
    for (let i = 0, next = 0; i < BOAST_ROUNDS; i++) {
      let boast: Boast | null = null;
      for (; next < tries.length; next++) {
        const { spot, speed } = tries[next]!;
        boast = boastOff(world, ball.position, spin, spot, speed);
        if (boast) break;
      }
      target = boast?.wall ?? target;
      const aimed =
        boast?.velocity ?? aimAt(p, ball.position, target, spin, { speed: style.speed! });
      swingAt(aimed);
      if (!boast || length(sub(aimed, last)) < SETTLED) break;
      last = aimed;
    }
    return { target, racket: { ...swing!, player, timing: timing.quality } };
  }
  let target = shotTarget(world, type, end, aim);
  const fixed =
    style.elevation !== undefined ? { elevation: style.elevation * DEG } : { speed: style.speed! };
  // The spin depends on the swing and the swing on the spin, so go round again.
  let aimed = ZERO;
  const settle = () => {
    for (let i = 0; i < 2; i++) {
      aimed = aimAt(p, ball.position, target, spin, fixed);
      swingAt(aimed);
    }
  };
  settle();
  // Judged on the line aimed for, so bad timing can still spoil the shot.
  const flown = (): BallState => ({
    position: ball.position,
    velocity: aimed,
    spin: turnLeft(spin, -timing.pull),
  });
  const dedans = type === "drive" ? dedansTarget(world, end, aim) : null;
  if (dedans && !blocked(world, flown(), TOUCHING, TOUCHING)) {
    target = dedans;
    settle();
  }
  if (type === "cut" || type === "lob") {
    let block = blocked(world, flown(), TOUCHING, TOUCHING);
    let elevation = Math.asin(aimed.y / length(aimed));
    if (block === "net") {
      // It drops on the way, so it needs more than the straight line over the net.
      const net = netAhead(world, flown());
      const rise = net.height + NET_MARGIN - ball.position.y;
      elevation = Math.max(elevation, Math.atan(rise / net.distance)) + CORRECTION;
    } else if (block === "ceiling") {
      // Over the same distance, the climb goes roughly with the elevation's tangent.
      const room = world.court.height - p.radius - CEILING_MARGIN - ball.position.y;
      const climb = peak(p, flown()) - ball.position.y;
      elevation = Math.atan((Math.tan(elevation) * room) / climb);
    }
    for (let i = 0; block && i < MAX_CORRECTIONS; i++) {
      aimed = aimAt(p, ball.position, target, spin, { elevation });
      swingAt(aimed);
      block = blocked(world, flown(), NET_MARGIN, CEILING_MARGIN);
      elevation = Math.min(MAX_ELEVATION, elevation + (block === "net" ? CORRECTION : -CORRECTION));
    }
  }
  return { target, racket: { ...swing!, player, timing: timing.quality } };
}
