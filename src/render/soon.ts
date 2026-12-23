import { NO_PLAN, planAssist } from "../game/assist.ts";
import { autoSoon, type Athlete, type AutoSoon } from "../game/player.ts";
import type { RallyState } from "../rules/rally.ts";
import { STEP, type SimState, type World } from "../sim/world.ts";
import { AUTO_LEAD } from "./racketArm.ts";

/**
 * Watches for the player's next auto-hit, to draw its backswing (260). The
 * ball's path is kept from frame to frame, as for the hit assist.
 */
export function createSoon(world: World) {
  let plan = NO_PLAN;
  return (a: Athlete, sim: SimState, rest: RallyState | null): AutoSoon | null => {
    // Nothing to look for in their own shot, a serve or a swing.
    if (!sim.live || sim.asleep || a.swing || a.serve || sim.lastHitTime === a.struck) return null;
    plan = planAssist(plan, world, sim, AUTO_LEAD + 2 * STEP);
    return plan.prediction && autoSoon(world.court, a, sim, rest, plan.prediction, AUTO_LEAD);
  };
}
