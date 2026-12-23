import { afterEach, describe, expect, it, vi } from "vitest";
import { playAi } from "../ai/headless.ts";
import { AI_PRESETS } from "../ai/presets.ts";
import { chaseName } from "../court/chase.ts";
import { standardCourt as court } from "../court/standard.ts";
import { OPPONENT_ID, PLAYER_ID } from "../game/ids.ts";
import { summarise, type Rest } from "../game/summary.ts";
import { playRest, receiverOf } from "../rules/match.ts";
import type { RallyOutcome } from "../rules/rally.ts";
import { createWorld } from "../sim/world.ts";
import {
  createSavedMatchStore,
  matchConfig,
  newMatch,
  parseMatch,
  savedJson,
  VERSION,
  type SavedMatch,
} from "./savedMatch.ts";
import type { MatchSetup } from "./settings.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

const setup: MatchSetup = { level: "hard", sets: 3, suddenDeath: true };

const point = (winner: string): RallyOutcome => ({ kind: "point", winner, reason: "dedans" });
const fault: RallyOutcome = { kind: "fault", reason: "faultDrop" };
const chase = (distance: number): RallyOutcome => ({
  kind: "chase",
  call: chaseName(court, { side: "service", distance }),
  reason: "chaseLaid",
});

/** A match after `outcomes`, as the game keeps it. */
function after(...outcomes: readonly RallyOutcome[]): SavedMatch {
  let m = newMatch(setup, PLAYER_ID);
  for (const outcome of outcomes) {
    const { match } = m;
    const rest: Rest = {
      server: match.server,
      receiver: receiverOf(match),
      faults: match.faults,
      striker: outcome.kind === "fault" ? null : match.server,
      playingFor: match.playOff.length > 0,
      outcome,
      strokes: 2,
    };
    m = { ...m, match: playRest(match, outcome).state, rests: [...m.rests, rest] };
  }
  return m;
}

const reload = (m: SavedMatch) => parseMatch(JSON.parse(savedJson(m)));

/** Storage in memory, holding `raw` for the match. */
function storage(raw?: string) {
  const m = new Map<string, string>(raw === undefined ? [] : [["realTennis.match", raw]]);
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => m.set(k, v),
    removeItem: (k: string) => m.delete(k),
  });
  return m;
}

describe("parseMatch", () => {
  it("brings back the setup, score, chases, server, faults and rests", () => {
    const cases = [
      after(),
      after(point(PLAYER_ID), fault),
      after(chase(1.5), point(OPPONENT_ID), fault),
      after(chase(1.5), chase(3), fault),
      after(chase(1.5), chase(3), {
        kind: "chaseOff",
        call: chaseName(court, { side: "service", distance: 1.5 }),
      }),
      after(...Array.from({ length: 4 }, () => point(OPPONENT_ID)), {
        kind: "let",
        reason: "letHindrance",
      }),
      after(...Array.from({ length: 30 }, () => point(PLAYER_ID)), chase(2)),
    ];
    for (const m of cases) expect(reload(m)).toEqual(m);
    expect(cases[3]!.match).toMatchObject({ server: OPPONENT_ID, faults: 1 });
    expect(cases[3]!.match.playOff).toHaveLength(2);
    expect(cases[6]!.match.sets).toEqual({ [PLAYER_ID]: 1, [OPPONENT_ID]: 0 });
  });

  it("brings back a real match as it stood", () => {
    const presets = { [PLAYER_ID]: AI_PRESETS.hard, [OPPONENT_ID]: AI_PRESETS.easy };
    const { state, rests } = playAi(
      createWorld(court),
      matchConfig(setup),
      presets,
      7,
      600,
      // Set up for the next rest, partway into a game after the first.
      (s) =>
        s.phase === "play" &&
        s.match.lastGame !== null &&
        s.match.lastPoint !== null &&
        !s.match.newGame,
    );
    expect(rests.length).toBeGreaterThan(4);
    const first = rests[0]!.server;
    const back = reload({ setup, first, match: state.match, rests })!;
    expect(back.match).toEqual(state.match);
    const players = [PLAYER_ID, OPPONENT_ID];
    expect(summarise(players, back.rests)).toEqual(summarise(players, rests));
  });

  it("ignores a save from another version", () => {
    const good = JSON.parse(savedJson(after(point(PLAYER_ID)))) as object;
    expect(parseMatch(good)).not.toBeNull();
    expect(parseMatch({ ...good, version: VERSION - 1 })).toBeNull();
    expect(parseMatch({ ...good, version: VERSION + 1 })).toBeNull();
    expect(parseMatch({ ...good, version: undefined })).toBeNull();
  });

  it("ignores a damaged save", () => {
    const good = JSON.parse(savedJson(after(point(PLAYER_ID)))) as Record<string, unknown>;
    const rest = (r: object) => ({
      ...good,
      rests: [{ outcome: point(PLAYER_ID), striker: null, strokes: 1, ...r }],
    });
    expect(parseMatch(rest({}))).not.toBeNull();
    const mark = (m: unknown) => rest({ outcome: { ...chase(2), call: { name: "Two", mark: m } } });
    const bad: unknown[] = [
      null,
      "x",
      3,
      [],
      {},
      { ...good, setup: null },
      { ...good, setup: { ...setup, level: "pro" } },
      { ...good, setup: { ...setup, sets: 2 } },
      { ...good, setup: { ...setup, suddenDeath: 1 } },
      { ...good, first: "machine" },
      { ...good, rests: {} },
      { ...good, rests: [null] },
      rest({ strokes: -1 }),
      rest({ strokes: 1.5 }),
      rest({ strokes: "2" }),
      rest({ striker: "machine" }),
      rest({ striker: undefined }),
      rest({ outcome: null }),
      rest({ outcome: { kind: "won", winner: PLAYER_ID, reason: "dedans" } }),
      rest({ outcome: { ...point("machine") } }),
      rest({ outcome: { kind: "point", winner: PLAYER_ID, reason: "toString" } }),
      rest({ outcome: { kind: "chaseOff" } }),
      mark(null),
      mark({ side: "left", distance: 2 }),
      mark({ side: "service", distance: null }),
      mark({ side: "service", distance: -1 }),
      mark({ side: "service", distance: 99 }),
    ];
    expect(bad.filter((b) => parseMatch(b) !== null)).toEqual([]);
  });

  it("ignores a chase laid while another is played off", () => {
    const m = after(chase(1.5), chase(3));
    expect(reload({ ...m, rests: [...m.rests, { ...m.rests[0]!, outcome: chase(2) }] })).toBeNull();
  });

  it("ignores a match that's already won", () => {
    const m = after(...Array.from({ length: 48 }, () => point(PLAYER_ID)));
    expect(m.match.winner).toBe(PLAYER_ID);
    expect(reload(m)).toBeNull();
  });
});

describe("createSavedMatchStore", () => {
  it("keeps the match across visits, replaces it and forgets it", () => {
    const kept = storage();
    const a = after(point(PLAYER_ID), fault);
    createSavedMatchStore().set(a);
    const store = createSavedMatchStore();
    expect(store.get()).toEqual(a);
    const b = after();
    store.set(b);
    expect(createSavedMatchStore().get()).toEqual(b);
    store.set(null);
    expect(store.get()).toBeNull();
    expect(createSavedMatchStore().get()).toBeNull();
    expect(kept.size).toBe(0);
  });

  it("has no match for nothing stored or bad JSON", () => {
    storage();
    expect(createSavedMatchStore().get()).toBeNull();
    for (const raw of ["", "{", "null", '{"version":1}']) {
      storage(raw);
      expect(createSavedMatchStore().get()).toBeNull();
    }
  });

  it("keeps the match until the page is closed if storage throws or is missing", () => {
    const boom = () => {
      throw new Error("denied");
    };
    for (const s of [{ getItem: boom, setItem: boom, removeItem: boom }, undefined]) {
      vi.stubGlobal("localStorage", s);
      const store = createSavedMatchStore();
      expect(store.get()).toBeNull();
      const m = after(fault);
      store.set(m);
      expect(store.get()).toBe(m);
      store.set(null);
      expect(store.get()).toBeNull();
    }
  });
});
