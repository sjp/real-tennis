import { SHOT_TYPES, type InputState, type ShotType } from "../input/input.ts";
import { athleteOf, playStep, startPlay, type PlayState } from "../game/play.ts";
import { playerCapsule } from "../game/player.ts";
import type { MatchConfig } from "../rules/match.ts";
import type { PlayerId } from "../rules/rally.ts";
import { decided, strokesIn, type Rest } from "../game/summary.ts";

export type { Rest };
import type { World } from "../sim/world.ts";
import { seeded } from "../util/random.ts";
import { aiInput, FRESH, type AiMemory } from "./ai.ts";
import type { AiPreset } from "./presets.ts";

/** The AI's view of a match, for the player `id`. */
export function viewOf(s: PlayState, id: PlayerId) {
  return {
    me: athleteOf(s, id),
    sim: s.sim,
    rally: s.rally,
    live: s.phase === "play",
    since: s.since,
  };
}

/** How many of each shot a player struck, services left out. */
export type ShotCounts = Readonly<Record<ShotType, number>>;

/**
 * Plays AI against AI until the match is won or `limit` seconds pass. Returns
 * the final state, every decided rest and each player's shots.
 */
export function playAi(
  world: World,
  config: MatchConfig,
  presets: Readonly<Record<PlayerId, AiPreset>>,
  seed: number,
  limit = Infinity,
  stop: (s: PlayState) => boolean = () => false,
): {
  readonly state: PlayState;
  readonly rests: readonly Rest[];
  readonly shots: Readonly<Record<PlayerId, ShotCounts>>;
} {
  const random = seeded(seed);
  let s = startPlay(
    world,
    config,
    random,
    Object.fromEntries(config.players.map((p) => [p, p])),
  ).state;
  const memory: Record<PlayerId, AiMemory> = Object.fromEntries(
    config.players.map((p) => [p, FRESH]),
  );
  const rests: Rest[] = [];
  const shots = Object.fromEntries(
    config.players.map((p) => [
      p,
      Object.fromEntries(SHOT_TYPES.map((t) => [t, 0])) as Record<ShotType, number>,
    ]),
  );
  let strokes = 0;
  while (s.phase !== "over" && s.sim.time < limit && !stop(s)) {
    const inputs: Record<PlayerId, InputState> = {};
    for (const id of config.players) {
      const r = aiInput(
        world,
        viewOf(s, id),
        presets[id]!,
        memory[id]!,
        random,
        playerCapsule(athleteOf(s, id)),
      );
      inputs[id] = r.input;
      memory[id] = r.memory;
    }
    const before = s;
    const r = playStep(world, s, inputs);
    s = r.state;
    strokes += strokesIn(before, r.events);
    for (const e of r.events) {
      if (e.type !== "racketHit") continue;
      const { swing, shot } = athleteOf(before, e.player);
      if (!swing?.serve) shots[e.player]![shot]++;
    }
    const rest = decided(before, s, strokes);
    if (rest) {
      rests.push(rest);
      strokes = 0;
    }
  }
  return { state: s, rests, shots };
}
