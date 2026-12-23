import { Vector3 } from "three";
import type { Athlete, AutoSoon } from "../game/player.ts";
import type { Vec3 } from "../sim/vec.ts";
import { drawArm, inFrame, moved, type DrawnArm } from "./racketArm.ts";
import {
  chestTurn,
  followLook,
  HEAD_Y,
  lookAt,
  nextStance,
  onChest,
  type Look,
  type Stance,
} from "./stance.ts";

/** The whole figure as last drawn, to carry on from in the next frame (261). */
export interface Figure {
  readonly stance: Stance;
  readonly arm: DrawnArm;
  readonly look: Look;
}

const HEAD = new Vector3(0, HEAD_Y, 0);
const AHEAD: Look = { yaw: 0, pitch: 0 };

/** Whether the athlete isn't where `last` was drawn, nor ran from there. */
export const elsewhere = (last: Figure, a: Athlete, time: number): boolean =>
  moved(last.arm.athlete, a, time - last.arm.time);

/**
 * The figure to draw at `time`, carrying on from the `last` one so nothing
 * jumps, or afresh when the player is put somewhere else. The head watches the
 * `ball`, given on court.
 */
export function drawFigure(
  last: Figure | null,
  athlete: Athlete,
  time: number,
  soon: AutoSoon | null = null,
  ball: Vec3 | null = null,
): Figure {
  if (last && (time < last.arm.time || elsewhere(last, athlete, time))) last = null;
  const dt = last ? time - last.arm.time : 0;
  const stance = nextStance(last?.stance ?? null, athlete, dt);
  const arm = drawArm(last?.arm ?? null, athlete, time, soon, stance.lean);
  let look = AHEAD;
  if (ball) {
    const { turn, tilt, crouch } = arm.pose;
    const { x, z } = athlete.motion.position;
    const head = onChest(HEAD, turn, tilt);
    head.y -= crouch;
    const to = inFrame(athlete, { x: ball.x - x, y: ball.y, z: ball.z - z });
    look = lookAt(to, head, chestTurn(turn, tilt));
  }
  return { stance, arm, look: last ? followLook(last.look, look, dt) : look };
}
