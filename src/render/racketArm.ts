import { Matrix4, Quaternion, Vector3 } from "three";
import type { ShotType } from "../input/input.ts";
import { FOLLOW_THROUGH, idealOffset, type AutoSoon, type Athlete } from "../game/player.ts";
import { forwardZ, standardPlayer } from "../player/movement.ts";
import { handPosition, SERVE_STYLES } from "../player/serve.ts";
import { SWING_TIME } from "../player/timing.ts";
import type { Vec3 } from "../sim/vec.ts";
import { STEP } from "../sim/world.ts";
import { PLAYER_JUMP } from "./blend.ts";
import { addTilt, onChest, UPRIGHT, WAIST, type Tilt } from "./stance.ts";

/**
 * The racket arm's pose, drawing only (260). Everything is in the player's
 * frame: facing +z, so the right is -x, with the origin on the floor between
 * the feet.
 */

// Law 4: at most 680 mm overall.
export const RACKET_LENGTH = 0.68;
export const HEAD_LENGTH = 0.25;
export const HANDLE_LENGTH = RACKET_LENGTH - HEAD_LENGTH;
/** From the hand to the middle of the head. */
const TO_CENTRE = HANDLE_LENGTH + HEAD_LENGTH / 2;

/** Both arms' segments. */
export const UPPER_ARM = 0.28;
export const FOREARM = 0.25;
export const SHOULDER_WIDTH = 0.21;
export const SHOULDER_Y = standardPlayer.height - 0.38;

/**
 * How the arm is held, and the chest that carries it. The shoulder's turn,
 * then the elbow and wrist bending about its local z.
 */
export interface ArmPose {
  /** The chest's turn to the left, and its tilt. */
  readonly turn: number;
  readonly tilt: Tilt;
  /** The shoulder joint as the chest carries it, before the crouch lowers it. */
  readonly shoulder: Vector3;
  /** Turns the upper arm, which lies along +x, from the shoulder. */
  readonly arm: Quaternion;
  readonly elbow: number;
  readonly wrist: number;
  /** How far the knees bend to lower the whole upper body. */
  readonly crouch: number;
}

/** The elbow's and wrist's angles from nearly straight to folded up, and how they go together. */
const STRAIGHT = { elbow: 0.15, wrist: 0.2 };
const FOLDED = { elbow: 2.05, wrist: 1.4 };
const bend = (k: number) => ({
  elbow: STRAIGHT.elbow + (FOLDED.elbow - STRAIGHT.elbow) * k,
  wrist: STRAIGHT.wrist + (FOLDED.wrist - STRAIGHT.wrist) * k,
});

/** The middle of the racket head from the shoulder, before the arm turns. */
function reach({ elbow, wrist }: { elbow: number; wrist: number }): Vector3 {
  const hand = elbow + wrist;
  return new Vector3(
    UPPER_ARM + FOREARM * Math.cos(elbow) + TO_CENTRE * Math.cos(hand),
    FOREARM * Math.sin(elbow) + TO_CENTRE * Math.sin(hand),
    0,
  );
}

const FURTHEST = reach(STRAIGHT).length();
/** The furthest the arm stretches before the knees start to bend. */
const COMFORTABLE = 0.95 * FURTHEST;
/** The most the knees bend to reach a low ball. */
const MAX_CROUCH = 0.45;

/** The middle of the racket head for a pose. */
export function racketCentre(p: ArmPose): Vector3 {
  const c = reach(p).applyQuaternion(p.arm).add(p.shoulder);
  c.y -= p.crouch;
  return c;
}

/** The chest and knees an arm is held on. */
type Base = Pick<ArmPose, "turn" | "tilt" | "shoulder" | "crouch">;

const SHOULDER = new Vector3(-SHOULDER_WIDTH, SHOULDER_Y, 0);

const base = (turn: number, tilt: Tilt, crouch: number): Base => ({
  turn,
  tilt,
  shoulder: onChest(SHOULDER, turn, tilt),
  crouch,
});

/** Axes for the plane of the arm: along `to`, and across it, away from `elbow`. */
function axes(to: Vector3, elbow: Vector3): Matrix4 {
  const x = to.clone().normalize();
  const y = elbow.clone().addScaledVector(x, -elbow.dot(x)).normalize().negate();
  return new Matrix4().makeBasis(x, y, new Vector3().crossVectors(x, y));
}

/**
 * Bends the arm so the middle of the racket head is at `at`, or as near as it
 * reaches. `elbow` is the way the elbow points.
 */
function armTo(at: Vector3, on: Base, elbow: Vector3): ArmPose {
  const { shoulder, crouch } = on;
  const to = at.clone().sub(shoulder);
  to.y += crouch;
  const distance = to.length();
  // Folding only ever brings the racket nearer.
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 16; i++) {
    const k = (lo + hi) / 2;
    if (reach(bend(k)).length() > distance) lo = k;
    else hi = k;
  }
  const angles = bend(lo);
  const r = reach(angles);
  // `r` leans to the arm's +y as it folds, so the elbow is on its -y side.
  const turn = axes(to, elbow).multiply(new Matrix4().makeRotationZ(-Math.atan2(r.y, r.x)));
  return { ...on, arm: new Quaternion().setFromRotationMatrix(turn), ...angles };
}

/** The knees' bend for the racket to reach down to `at`. */
function crouchFor(at: Vector3, shoulder: Vector3): number {
  // Bending doesn't help with a ball that's far out to the side.
  const across = Math.min(0.9 * COMFORTABLE, Math.hypot(at.x - shoulder.x, at.z - shoulder.z));
  const down = Math.sqrt(COMFORTABLE ** 2 - across ** 2);
  return Math.min(MAX_CROUCH, Math.max(0, shoulder.y - at.y - down));
}

/** The furthest the chest leans to reach a ball. */
const MAX_LEAN = (25 * Math.PI) / 180;

/** The chest and knees for the racket to reach `at`: bending for a low ball, leaning to a far one. */
function reachFor(at: Vector3, turn: number, lean: Tilt): Base {
  const up = base(turn, lean, 0);
  const crouch = crouchFor(at, up.shoulder);
  const way = at.clone().sub(up.shoulder).setY(0).normalize();
  let best = { on: { ...up, crouch }, short: Infinity };
  // No further than it needs to: too far, and a high ball is out of reach again.
  for (let by = 0; by <= MAX_LEAN && best.short > COMFORTABLE; by += MAX_LEAN / 16) {
    const on = base(turn, addTilt(lean, { forward: way.z * by, side: way.x * by }), crouch);
    const { x, y, z } = on.shoulder;
    const short = Math.hypot(at.x - x, at.y + crouch - y, at.z - z);
    if (short < best.short) best = { on, short };
  }
  return best.on;
}

function mix(a: ArmPose, b: ArmPose, k: number): ArmPose {
  const n = (x: number, y: number) => x + (y - x) * k;
  const tilt = {
    forward: n(a.tilt.forward, b.tilt.forward),
    side: n(a.tilt.side, b.tilt.side),
  };
  return {
    ...base(n(a.turn, b.turn), tilt, n(a.crouch, b.crouch)),
    arm: a.arm.clone().slerp(b.arm, k),
    elbow: n(a.elbow, b.elbow),
    wrist: n(a.wrist, b.wrist),
  };
}

const v = (x: number, y: number, z: number) => new Vector3(x, y, z);

/** Waiting: the racket up in front, on the right. */
const wait = (on: Base) => {
  const { x, z } = on.shoulder;
  return armTo(v(x - 0.21, 1.12 - on.crouch, z + 0.5), on, v(-0.3, -1, -0.3));
};

/** Ready for the ball: knees bent, leaning a little forwards. */
const READY: Tilt = { forward: (10 * Math.PI) / 180, side: 0 };
export const REST = wait(base(0, READY, 0.1));
/** About to serve, standing up. */
const STANDING = wait(base(0, UPRIGHT, 0));

/** The same arm on a chest leaning further. */
const leant = (p: ArmPose, lean: Tilt): ArmPose =>
  lean.forward === 0 && lean.side === 0
    ? p
    : { ...p, ...base(p.turn, addTilt(p.tilt, lean), p.crouch) };

/** The chest's turn at the end of the backswing, at contact and at the end of the follow-through. */
interface Turns {
  readonly back: number;
  readonly hit: number;
  readonly through: number;
}

// The right shoulder goes back for a forehand, and comes round in front for a
// backhand, so the arm clears the chest.
const TURNS: Record<"forehand" | "backhand" | "serve", Turns> = {
  forehand: { back: -0.8, hit: 0.1, through: 0.6 },
  backhand: { back: 1.25, hit: 1, through: 0.1 },
  serve: { back: -0.6, hit: 0.15, through: 0.7 },
};

/** Where the middle of the racket is at the end of the backswing and of the follow-through. */
interface Path {
  readonly back: Vector3;
  readonly through: Vector3;
}

// How each stroke looks is from memory: ⚠ verify against match video.
const FOREHAND: Record<ShotType, Path> = {
  // Low to high, finishing across the body.
  drive: { back: v(-0.7, 0.85, -0.55), through: v(0.25, 1.6, 0.7) },
  // High to low.
  cut: { back: v(-0.65, 1.75, -0.5), through: v(-0.1, 0.85, 0.85) },
  // From low, up in front.
  lob: { back: v(-0.6, 0.65, -0.4), through: v(-0.2, 1.95, 0.65) },
  // Flat.
  boast: { back: v(-0.7, 1.4, -0.55), through: v(0.1, 1.15, 0.85) },
};
const BACKHAND: Record<ShotType, Path> = {
  drive: { back: v(0.6, 0.95, -0.15), through: v(-0.65, 1.6, 0.7) },
  cut: { back: v(0.5, 1.75, -0.1), through: v(-0.15, 0.85, 0.9) },
  lob: { back: v(0.6, 0.75, -0.05), through: v(0, 1.95, 0.7) },
  boast: { back: v(0.6, 1.4, -0.15), through: v(-0.35, 1.15, 0.9) },
};
const SERVE = {
  /** Back behind the head, up to the ball, then down across the body. */
  overarm: { back: v(-0.4, 1.65, -0.6), through: v(0.2, 0.85, 0.7) },
  /** Back and low, up through the ball, and on up in front. */
  underarm: { back: v(-0.55, 0.8, -0.55), through: v(-0.25, 1.8, 0.8) },
};

/** A stroke to draw. */
export interface Stroke {
  readonly shot: ShotType;
  /** Index into SERVE_STYLES, or null for a rally stroke. */
  readonly serve: number | null;
  readonly backhand: boolean;
  /** Where the ball is met. */
  readonly at: Vec3;
  /** How long before contact the arm starts back. */
  readonly lead: number;
}

/** The part of the backswing spent going back; the rest swings through to contact. */
const TAKE_BACK = 0.35;

/**
 * The arm `t` seconds after contact, negative before it. The middle of the
 * racket head meets the ball exactly at contact, if it can reach it. `lean`
 * is the chest's lean from running.
 */
export function strokePose(s: Stroke, t: number, lean: Tilt = UPRIGHT): ArmPose {
  const rest = leant(s.serve === null ? REST : STANDING, lean);
  if (t <= -s.lead) return rest;
  const at = v(s.at.x, s.at.y, s.at.z);
  const path =
    s.serve === null
      ? (s.backhand ? BACKHAND : FOREHAND)[s.shot]
      : SERVE[SERVE_STYLES[s.serve]!.overarm ? "overarm" : "underarm"];
  const turns = TURNS[s.serve !== null ? "serve" : s.backhand ? "backhand" : "forehand"];
  const reached = reachFor(at, turns.hit, lean);
  // The elbow hangs down, and in towards the body for a ball by the feet.
  const down = s.backhand ? v(-0.4, -1, 0.3) : v(0.1, -1, -0.6);
  const contact = armTo(at, reached, down);
  if (t >= 0) {
    const k = Math.min(1, t / FOLLOW_THROUGH);
    const through = armTo(path.through, base(turns.through, lean, reached.crouch / 2), down);
    // Slowing to a stop.
    return mix(contact, through, 1 - (1 - k) ** 1.5);
  }
  // A backhand is taken back with the elbow in front of the chest.
  const full = armTo(
    path.back,
    base(turns.back, lean, reached.crouch / 2),
    s.backhand ? v(0, -0.5, 1) : down,
  );
  // With less time than a swing takes, it only goes part of the way back.
  const back = mix(rest, full, Math.min(1, s.lead / SWING_TIME));
  const k = 1 + t / s.lead;
  if (k < TAKE_BACK) return mix(rest, back, k / TAKE_BACK);
  return mix(back, contact, ((k - TAKE_BACK) / (1 - TAKE_BACK)) ** 1.5);
}

/** The arm as last drawn, to carry on from in the next frame. */
export interface DrawnArm {
  readonly pose: ArmPose;
  readonly time: number;
  readonly athlete: Athlete;
  readonly stroke: Stroke | null;
}

/** The fastest the arm turns (rad/s) and the shoulder and knees move (m/s): just over a swing's. */
const MAX_TURN = 25;
const MAX_SLIDE = 3;
/** How quickly the arm eases back to rest (s). */
const EASE = 0.12;
/** Further out than this, the ball was missed by too much to stretch for (m). */
const HOPELESS = 1.9;

/** A point `at` from the body in court directions, in the player's frame. */
export const inFrame = (a: Athlete, at: Vec3): Vec3 => {
  const f = forwardZ(a.end);
  return { x: at.x * f, y: at.y, z: at.z * f };
};

/** The stroke the athlete is playing now, or is about to, and the time since contact. */
function strokeAt(
  a: Athlete,
  time: number,
  soon: AutoSoon | null,
  last: DrawnArm | null,
): { readonly stroke: Stroke; readonly t: number } | null {
  const { swing, shot } = a;
  if (!swing) {
    if (!soon) return null;
    const at = inFrame(a, soon.at);
    // Seen late, e.g. as the player turns towards the ball, there's less time to go back.
    const lead = last?.stroke && !last.athlete.swing ? last.stroke.lead : soon.time - time;
    const stroke = { shot, serve: null, backhand: at.x > 0, at, lead: Math.max(lead, STEP) };
    return { stroke, t: time - soon.time };
  }
  const t = time - swing.start - SWING_TIME;
  let at = swing.at;
  if (!at) {
    // Not there yet: where the ball and the body will be.
    const ball = swing.path[Math.min(swing.path.length - 1, Math.round(SWING_TIME / STEP))];
    const { position: p, velocity } = a.motion;
    const left = Math.max(0, -t);
    if (ball)
      at = {
        x: ball.x - p.x - velocity.x * left,
        y: ball.y,
        z: ball.z - p.z - velocity.z * left,
      };
  }
  let met = at && inFrame(a, at);
  // One swing keeps to one side.
  const same = last?.stroke && last.athlete.swing?.start === swing.start;
  const backhand = !swing.serve && (same ? last.stroke.backhand : (met?.x ?? 0) > 0);
  if (!met || Math.hypot(met.x, met.z) > HOPELESS || met.y > SHOULDER_Y + FURTHEST)
    met = swing.serve
      ? handPosition({ x: 0, z: 0 }, "service", SERVE_STYLES[a.serveStyle]!.contactHeight)
      : { ...idealOffset("service", backhand), y: 1 };
  const serve = swing.serve ? a.serveStyle : null;
  return { stroke: { shot, serve, backhand, at: met, lead: SWING_TIME }, t };
}

/** `from` moved towards `to`, no faster than an arm goes. */
function follow(from: ArmPose, to: ArmPose, dt: number): ArmPose {
  const step = (a: number, b: number, most: number) => a + Math.min(most, Math.max(-most, b - a));
  // The furthest the chest's turn and tilt can move the shoulder.
  const slide =
    SHOULDER_WIDTH * Math.abs(to.turn - from.turn) +
    SHOULDER.distanceTo(v(0, WAIST, 0)) *
      Math.hypot(to.tilt.forward - from.tilt.forward, to.tilt.side - from.tilt.side);
  const k = Math.min(1, (MAX_SLIDE * dt) / Math.max(slide, 1e-9));
  const chest = mix(from, to, k);
  return {
    ...base(chest.turn, chest.tilt, step(from.crouch, to.crouch, MAX_SLIDE * dt)),
    arm: from.arm.clone().rotateTowards(to.arm, MAX_TURN * dt),
    elbow: step(from.elbow, to.elbow, MAX_TURN * dt),
    wrist: step(from.wrist, to.wrist, MAX_TURN * dt),
  };
}

/**
 * The arm to draw at `time`, carrying on from the `last` one drawn, so it
 * never jumps: a stroke that starts or changes without warning is caught up
 * with, and the arm eases to rest after one. It starts afresh when the player
 * is put somewhere else, e.g. for a new rest. `soon` is the auto-hit coming,
 * which is taken back for early, and `lean` the chest's lean from running.
 */
export function drawArm(
  last: DrawnArm | null,
  athlete: Athlete,
  time: number,
  soon: AutoSoon | null = null,
  lean: Tilt = UPRIGHT,
): DrawnArm {
  const now = strokeAt(athlete, time, soon, last);
  const drawn = { time, athlete, stroke: now?.stroke ?? null };
  const rest = leant(athlete.serve ? STANDING : REST, lean);
  const target = now ? strokePose(now.stroke, now.t, lean) : rest;
  const dt = last ? time - last.time : 0;
  if (!last || dt < 0 || moved(last.athlete, athlete, dt)) return { ...drawn, pose: target };
  const next = now ? target : mix(last.pose, rest, 1 - Math.exp(-dt / EASE));
  return { ...drawn, pose: follow(last.pose, next, dt) };
}

/** Whether the athlete was put somewhere else, rather than running there. */
export function moved(a: Athlete, b: Athlete, dt: number): boolean {
  const { position: p } = a.motion;
  const { position: q } = b.motion;
  const ran = standardPlayer.sprintSpeed * dt;
  return a.end !== b.end || Math.hypot(q.x - p.x, q.z - p.z) > PLAYER_JUMP + ran;
}

/** How long before an auto-hit its backswing is drawn from (s). */
export const AUTO_LEAD = 0.35;
