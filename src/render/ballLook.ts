import type { CourtDefinition, Vec3 } from "../court/types.ts";
import type { BallState } from "../sim/ball.ts";

// How the ball is drawn so it can be seen and judged (262). None of it touches the physics.

/** The ball to draw this frame, between two steps. */
export interface DrawnBall {
  position: Vec3;
  /** The sim clock, which stops while play is paused. */
  time: number;
  /** The latest step's, for its velocity and spin. */
  state: BallState;
}

/** Up to this many pixels across, a ball is drawn at twice its size; from `TRUE_PX`, at its own. */
const DOUBLE_PX = 2;
const TRUE_PX = 8;

/**
 * How much larger than life to draw a ball that would be `px` across: 1 up
 * close, 2 far away. In between it grows in step with the distance, so a ball
 * going away still shrinks all the way.
 */
export function ballScale(px: number): number {
  const far = (TRUE_PX / px - 1) / (TRUE_PX / DOUBLE_PX - 1);
  return 1 + Math.max(0, Math.min(1, far));
}

/**
 * The pixels across a ball `distance` away, on a screen `height` high. `focal`
 * is the camera's: 1 / tan(half its field of view).
 */
export function ballPixels(radius: number, distance: number, height: number, focal: number) {
  return (radius * height * focal) / distance;
}

/** What the ball's shadow falls on. */
export type Ground = "floor" | "side" | "dedans" | "grille";

/**
 * What's under a ball at `p`: the floor, or a penthouse roof beyond its edge.
 * Null inside an opening, under the roof.
 */
export function groundUnder(court: CourtDefinition, p: Vec3): Ground | null {
  const { depth } = court.penthouses;
  // How far up each roof, 0 at its edge. They meet where these are equal.
  const side = (p.x - court.floor.width / 2) / depth.side;
  const dedans = (-p.z - court.floor.length / 2) / depth.dedans;
  const grille = (p.z - court.floor.length / 2) / depth.grille;
  const up = Math.max(side, dedans, grille);
  if (up <= 0) return "floor";
  const roof = up === side ? "side" : up === dedans ? "dedans" : "grille";
  return p.y >= groundHeight(court, roof, p) ? roof : null;
}

/** The height of `ground` at `p`. */
export function groundHeight(court: CourtDefinition, ground: Ground, p: Vec3): number {
  if (ground === "floor") return 0;
  const { edgeHeight, wallHeight, depth } = court.penthouses;
  const out =
    ground === "side"
      ? p.x - court.floor.width / 2
      : (ground === "dedans" ? -p.z : p.z) - court.floor.length / 2;
  return edgeHeight + ((wallHeight - edgeHeight) * out) / depth[ground];
}

/** The shadow's width in metres under a ball on the ground, and as it gets far above. */
const SHADOW_LOW = 0.42;
const SHADOW_HIGH = 0.3;
/** The height at which the shadow is halfway between the two. */
const SHADOW_HALF = 2;
/** The shadow's opacity far below the ball: faint, but still there to show where a lob is. */
const SHADOW_FAINT = 0.6;

const nearness = (height: number) => SHADOW_HALF / (SHADOW_HALF + Math.max(0, height));

/** The width of the shadow of a ball `height` above the ground, in metres. */
export function shadowSize(height: number): number {
  return SHADOW_HIGH + (SHADOW_LOW - SHADOW_HIGH) * nearness(height);
}

/** Its opacity, 0–1. */
export function shadowOpacity(height: number): number {
  return SHADOW_FAINT + (1 - SHADOW_FAINT) * nearness(height);
}

/** The most the seams are drawn turning, in radians a second. ⚠ verify in play. */
const MAX_TURN = 25;

/**
 * How fast to draw a ball spinning at `rate` rad/s. A cut turns the ball about
 * half way round between frames, which looks like flicker, or like turning the
 * other way. Fast spins are slowed so that it can be followed; more spin still
 * turns faster, and a slow one is hardly changed.
 */
export function drawnTurn(rate: number): number {
  return rate / (1 + rate / MAX_TURN);
}

/** Seconds of flight the trail covers. */
export const TRAIL_TIME = 0.1;
/** Speeds (m/s) from which there's a trail, and from which it's at its strongest. */
const TRAIL_FROM = 8;
const TRAIL_FULL = 18;
const TRAIL_OPACITY = 0.35;

/** The trail's opacity behind a ball at `speed`: none for a slow one. */
export function trailOpacity(speed: number): number {
  const k = (speed - TRAIL_FROM) / (TRAIL_FULL - TRAIL_FROM);
  return TRAIL_OPACITY * Math.max(0, Math.min(1, k));
}

/** Further than any ball moves in `dt` seconds: it was fed or reset. */
export function jumped(distance: number, dt: number): boolean {
  return dt < 0 || distance > 0.5 + 60 * dt;
}

/** Where the ball has just been. Reuses its memory: it's written every frame. */
export interface Trail {
  /** Forgets the past, e.g. for a new ball. */
  clear(): void;
  add(time: number, p: Vec3): void;
  /** Writes where the ball was at `time` into `out` at `i`, or the nearest it knows to it. */
  at(time: number, out: Float32Array, i: number): void;
}

/** Enough points for `TRAIL_TIME` at 240 frames a second. */
const POINTS = 32;

export function createTrail(): Trail {
  // Time, x, y, z for each point, in a ring.
  const ring = new Float64Array(POINTS * 4);
  let last = -1;
  let count = 0;
  /** The offset of the point `back` before the latest. */
  const offset = (back: number) => ((last - back + POINTS) % POINTS) * 4;
  return {
    clear: () => {
      count = 0;
    },
    add: (time, p) => {
      last = (last + 1) % POINTS;
      count = Math.min(count + 1, POINTS);
      const o = last * 4;
      ring[o] = time;
      ring[o + 1] = p.x;
      ring[o + 2] = p.y;
      ring[o + 3] = p.z;
    },
    at: (time, out, i) => {
      if (count === 0) return;
      let back = 0;
      while (back < count - 1 && ring[offset(back)]! > time) back++;
      const a = offset(back);
      const b = offset(Math.max(0, back - 1));
      const gap = ring[b]! - ring[a]!;
      const t = gap > 0 ? Math.max(0, Math.min(1, (time - ring[a]!) / gap)) : 0;
      for (let k = 0; k < 3; k++) {
        const from = ring[a + 1 + k]!;
        out[i + k] = from + (ring[b + 1 + k]! - from) * t;
      }
    },
  };
}
