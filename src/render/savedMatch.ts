import type { AiLevel } from "../ai/presets.ts";
import { chaseName, type ChaseCall } from "../court/chase.ts";
import { standardCourt as court } from "../court/standard.ts";
import { OPPONENT_ID, PLAYER_ID } from "../game/ids.ts";
import type { Rest } from "../game/summary.ts";
import {
  playRest,
  receiverOf,
  startMatch,
  type MatchConfig,
  type MatchState,
} from "../rules/match.ts";
import type { PlayerId, RallyOutcome } from "../rules/rally.ts";
import { TEACHING, type TeachingId } from "../rules/teaching.ts";
import type { MatchSetup } from "./settings.ts";

const KEY = "realTennis.match";

/** Raise this when an older save would no longer mean the same match. */
export const VERSION = 1;

/** A match between rests, to carry on with later (271). */
export interface SavedMatch {
  readonly setup: MatchSetup;
  /** Who served first, after the toss. */
  readonly first: PlayerId;
  readonly match: MatchState;
  /** Decided rests, for the summary. */
  readonly rests: readonly Rest[];
}

export function matchConfig({ sets, suddenDeath }: MatchSetup): MatchConfig {
  return { players: [PLAYER_ID, OPPONENT_ID], sets, suddenDeath };
}

/** The match before its first rest. */
export function newMatch(setup: MatchSetup, first: PlayerId): SavedMatch {
  return { setup, first, match: startMatch(court, matchConfig(setup), first), rests: [] };
}

/**
 * What's stored: the setup and what decided each rest. The score is worked out
 * again from those on loading, so a save can't hold an impossible one.
 */
export function savedJson({ setup, first, rests }: SavedMatch): string {
  return JSON.stringify({
    version: VERSION,
    setup,
    first,
    rests: rests.map(({ outcome, striker, strokes }) => ({ outcome, striker, strokes })),
  });
}

const LEVELS: readonly unknown[] = ["easy", "medium", "hard"] satisfies AiLevel[];
const SETS: readonly unknown[] = [1, 3, 5] satisfies MatchSetup["sets"][];

const object = (v: unknown): Record<string, unknown> =>
  typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {};
const isPlayer = (v: unknown): v is PlayerId => v === PLAYER_ID || v === OPPONENT_ID;
const isReason = (v: unknown): v is TeachingId =>
  typeof v === "string" && Object.hasOwn(TEACHING, v);

function parseCall(raw: unknown): ChaseCall | null {
  const { side, distance } = object(object(raw).mark);
  if (side !== "service" && side !== "hazard") return null;
  if (typeof distance !== "number" || distance < 0 || distance > court.floor.length / 2)
    return null;
  return chaseName(court, { side, distance });
}

/** What decided a rest, or null if it couldn't have from `m`. */
function parseOutcome(m: MatchState, raw: unknown): RallyOutcome | null {
  const { kind, winner, reason, call: rawCall } = object(raw);
  // Only a chase being played off can be off, and none is laid meanwhile (Laws 9.2, 9.3(b)).
  if (kind === "chaseOff") {
    const call = m.playOff[0];
    return call ? { kind, call } : null;
  }
  if (!isReason(reason)) return null;
  switch (kind) {
    case "point":
      return isPlayer(winner) ? { kind, winner, reason } : null;
    case "chase": {
      const call = m.playOff.length === 0 ? parseCall(rawCall) : null;
      return call && { kind, call, reason };
    }
    case "fault":
    case "let":
      return { kind, reason };
    default:
      return null;
  }
}

/** An unfinished match from stored JSON, or null if anything in it is missing or wrong. */
export function parseMatch(raw: unknown): SavedMatch | null {
  const r = object(raw);
  const { level, sets, suddenDeath } = object(r.setup);
  if (r.version !== VERSION || !isPlayer(r.first) || !Array.isArray(r.rests)) return null;
  if (!LEVELS.includes(level) || !SETS.includes(sets) || typeof suddenDeath !== "boolean")
    return null;
  const setup = { level, sets, suddenDeath } as MatchSetup;
  const start = newMatch(setup, r.first);
  let match = start.match;
  const rests: Rest[] = [];
  for (const item of r.rests as readonly unknown[]) {
    const { outcome: rawOutcome, striker, strokes } = object(item);
    const outcome = parseOutcome(match, rawOutcome);
    if (!outcome || (striker !== null && !isPlayer(striker))) return null;
    if (typeof strokes !== "number" || !Number.isInteger(strokes) || strokes < 0) return null;
    rests.push({
      server: match.server,
      receiver: receiverOf(match),
      faults: match.faults,
      striker,
      playingFor: match.playOff.length > 0,
      outcome,
      strokes,
    });
    match = playRest(match, outcome).state;
    if (match.winner !== null) return null;
  }
  return { ...start, match, rests };
}

function load(): SavedMatch | null {
  try {
    return parseMatch(JSON.parse(localStorage.getItem(KEY) ?? "null"));
  } catch {
    return null;
  }
}

function save(m: SavedMatch | null) {
  try {
    if (m) localStorage.setItem(KEY, savedJson(m));
    else localStorage.removeItem(KEY);
  } catch {
    // Without storage, the match can be carried on until the page is closed.
  }
}

/** The unfinished match, if there is one. */
export interface SavedMatchStore {
  readonly get: () => SavedMatch | null;
  /** Keeps `m` in place of any other, or null for none. */
  readonly set: (m: SavedMatch | null) => void;
}

export function createSavedMatchStore(): SavedMatchStore {
  let state = load();
  return {
    get: () => state,
    set: (m) => {
      state = m;
      save(m);
    },
  };
}

/** The one store for the page. */
export const savedMatch = createSavedMatchStore();
