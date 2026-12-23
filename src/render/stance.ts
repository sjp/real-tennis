import { Quaternion, Vector3 } from "three";
import type { FloorPoint, Vec3 } from "../court/types.ts";
import type { Athlete } from "../game/player.ts";
import { forwardZ, standardPlayer } from "../player/movement.ts";
import { HIP } from "./legs.ts";

/**
 * How the body is held, drawing only (261): the lean, the turn of the chest
 * and hips, and where the head looks. As for the arm, everything is in the
 * player's frame: facing +z, so the right is -x. Positive turns are to the
 * player's left. How it all looks is from memory: ⚠ verify against match video.
 */

const DEG = Math.PI / 180;

/** The chest leans and turns about the belt. */
export const WAIST = HIP + 0.07;
export const HEAD_Y = standardPlayer.height - 0.12;

/** How far the chest tips forward and towards +x (rad). */
export interface Tilt {
  readonly forward: number;
  readonly side: number;
}

export const UPRIGHT: Tilt = { forward: 0, side: 0 };
/** The furthest the chest tips, all told. */
const MAX_TILT = 35 * DEG;

/** The sum of two tilts, no further than the chest goes. */
export function addTilt(a: Tilt, b: Tilt): Tilt {
  const forward = a.forward + b.forward;
  const side = a.side + b.side;
  const k = Math.min(1, MAX_TILT / Math.max(MAX_TILT, Math.hypot(forward, side)));
  return { forward: forward * k, side: side * k };
}

const UP = new Vector3(0, 1, 0);

/** The chest's rotation: turned, then tipped. */
export function chestTurn(turn: number, { forward, side }: Tilt): Quaternion {
  const q = new Quaternion().setFromAxisAngle(UP, turn);
  const angle = Math.hypot(forward, side);
  if (angle < 1e-9) return q;
  const axis = new Vector3(forward / angle, 0, -side / angle);
  return new Quaternion().setFromAxisAngle(axis, angle).multiply(q);
}

/** Where a point of the upright body goes when the chest carries it. */
export function onChest(p: Vector3, turn: number, tilt: Tilt): Vector3 {
  const q = p.clone();
  q.y -= WAIST;
  q.applyQuaternion(chestTurn(turn, tilt));
  q.y += WAIST;
  return q;
}

/** The lean into a run (rad per m/s of speed), and into a start or a stop. */
const RUN_LEAN = 0.8 * DEG;
const START_LEAN = 4 * DEG;
/** How long a change of speed is leant into (s). */
const SETTLE = 0.25;
/** How far the hips turn towards a sideways run, and with the chest. */
const HIP_TURN = 45 * DEG;
const HIP_SHARE = 0.4;
/** The neck's limits, from the chest. */
export const MAX_LOOK = { yaw: 75 * DEG, up: 45 * DEG, down: 40 * DEG };
/** How quickly the lean, hips and head get where they're going (s). */
const EASE = 0.09;

/** The stance as last drawn, to carry on from in the next frame. */
export interface Stance {
  /** The lean from running. */
  readonly lean: Tilt;
  /** The hips' turn from running. */
  readonly hips: number;
  /** The velocity a moment ago, in the player's frame. */
  readonly was: FloorPoint;
}

const mix = (a: number, b: number, k: number) => a + (b - a) * k;

/** The velocity in the player's frame. */
export function velocityIn(a: Athlete): FloorPoint {
  const f = forwardZ(a.end);
  return { x: a.motion.velocity.x * f, z: a.motion.velocity.z * f };
}

/** The stance `dt` seconds on from the `last` one, or afresh without one. */
export function nextStance(last: Stance | null, a: Athlete, dt: number): Stance {
  const v = velocityIn(a);
  last ??= { lean: UPRIGHT, hips: 0, was: v };
  const settle = 1 - Math.exp(-dt / SETTLE);
  const was = { x: mix(last.was.x, v.x, settle), z: mix(last.was.z, v.z, settle) };
  const lean = (now: number, then: number) => RUN_LEAN * now + START_LEAN * (now - then);
  const speed = Math.max(standardPlayer.runSpeed, Math.hypot(v.x, v.z));
  const k = 1 - Math.exp(-dt / EASE);
  return {
    was,
    lean: {
      forward: mix(last.lean.forward, lean(v.z, was.z), k),
      side: mix(last.lean.side, lean(v.x, was.x), k),
    },
    // Not turned by running back: the player still faces the net.
    hips: mix(last.hips, (HIP_TURN * v.x) / speed, k),
  };
}

/** The hips' turn, going part of the way round with the chest. */
export const hipTurn = (s: Stance, chest: number): number => s.hips + HIP_SHARE * chest;

/** Which way the head faces, from the chest. */
export interface Look {
  readonly yaw: number;
  /** Positive is up. */
  readonly pitch: number;
}

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

/**
 * The head's turn towards a ball at `ball` in the player's frame, as far as
 * the neck goes. `chest` is the chest's rotation, and `head` the head's middle.
 */
export function lookAt(ball: Vec3, head: Vector3, chest: Quaternion): Look {
  const to = new Vector3(ball.x, ball.y, ball.z).sub(head).applyQuaternion(chest.clone().invert());
  const { yaw, up, down } = MAX_LOOK;
  return {
    yaw: clamp(Math.atan2(to.x, to.z), -yaw, yaw),
    pitch: clamp(Math.atan2(to.y, Math.hypot(to.x, to.z)), -down, up),
  };
}

/** The head `dt` seconds on, turning from `last` to `to`. */
export function followLook(last: Look, to: Look, dt: number): Look {
  const k = 1 - Math.exp(-dt / EASE);
  return { yaw: mix(last.yaw, to.yaw, k), pitch: mix(last.pitch, to.pitch, k) };
}
