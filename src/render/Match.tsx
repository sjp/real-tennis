import { memo, useState } from "react";
import { aiInput, FRESH, type AiMemory } from "../ai/ai.ts";
import { AI_PRESETS, type AiLevel } from "../ai/presets.ts";
import {
  athleteOf,
  CALL_PAUSE,
  playFrom,
  playStep,
  startPlay,
  type PlayState,
} from "../game/play.ts";
import { restResult, type RestResult } from "../game/result.ts";
import { playerCapsule, type Athlete } from "../game/player.ts";
import { OPPONENT_ID, PLAYER_ID } from "../game/ids.ts";
import { touch as createTouch, type Touch } from "../input/touch.ts";
import { useCompact, useTouchShown } from "./inputMode.ts";
import { settings, useSettings, type MatchSetup as Setup } from "./settings.ts";
import { callScore, type Labels } from "../rules/score.ts";
import type { MatchState } from "../rules/match.ts";
import type { TeachingEvent } from "../rules/teaching.ts";
import { matchConfig, newMatch, savedMatch, type SavedMatch } from "./savedMatch.ts";
import { EXPLANATIONS } from "../teach/content.ts";
import {
  createExplainStore,
  explainCalls,
  focusOf,
  useExplainer,
  type ExplainStore,
} from "./explainStore.ts";
import { PauseMenu } from "./pause.tsx";
import { Summary } from "./Summary.tsx";
import { RestModal } from "./RestModal.tsx";
import { Scoreboard, type Side } from "./Scoreboard.tsx";
import { decided, strokesIn, type Rest } from "../game/summary.ts";
import { createHud, useHud, type HudStore } from "./hud.ts";
import { usePlayUi } from "./playUi.ts";
import { Player, type PlayerView } from "./Player.tsx";
import { hear } from "../audio/engine.ts";
import { length } from "../sim/vec.ts";
import { describeEvent, describeNotice, HIGHLIGHT, hudPanel, centred, FPS } from "./view.ts";
import { FpsMeter } from "./Fps.tsx";
import { BALL_JUMP, blendAthlete, blendTime, blendVec, createBlend, type Blend } from "./blend.ts";
import {
  Explanation,
  HelpPanel,
  HudChases,
  PlayScene,
  PlayStage,
  PlayTouch,
  type PlayViews,
} from "./play.tsx";
import { BallMesh } from "./Ball.tsx";
import { useAnnouncer, type Announcer } from "./announce.ts";
import {
  chasesOf,
  choiceOf as choice,
  createStore,
  OPPONENT_TRIM,
  type Chases,
  type Store as StateStore,
} from "./playState.ts";
import { createSoon } from "./soon.ts";
import { useStepLoop } from "./useStepLoop.ts";
import { world } from "./world.ts";

const LABELS: Labels = { [PLAYER_ID]: "Player", [OPPONENT_ID]: "Opponent" };
/** The scoreboard's rows, in the players' colours lightened to read on the dark HUD. */
const SIDES: readonly [Side, Side] = [
  { id: PLAYER_ID, label: "Player", color: "#8ab8ff" },
  { id: OPPONENT_ID, label: "Opponent", color: "#ff9b8f" },
];

interface Game {
  readonly play: PlayState;
  readonly memory: AiMemory;
  /** Decided rests, for the summary. */
  readonly rests: readonly Rest[];
  /** Strokes in the rest in play. */
  readonly strokes: number;
}

/** The match, owned outside React and stepped every frame. */
type Store = StateStore<Game>;

interface Hud extends Chases {
  readonly match: MatchState;
  /** The Marker's call of the score. */
  readonly call: string;
  /** The rest just decided, shown until the Marker's pause ends (160). */
  readonly result: RestResult | null;
  readonly choice: string;
  readonly last: string | null;
  /** The Marker's latest calls. */
  readonly calls: readonly string[];
  readonly event: string | null;
  readonly over: boolean;
}

/** A request, from the result modal, to end the Marker's pause now. */
interface Skip {
  request(): void;
  /** Whether one was made since the last call. */
  take(): boolean;
}

function createSkip(): Skip {
  let requested = false;
  return {
    request: () => {
      requested = true;
    },
    take: () => {
      const r = requested;
      requested = false;
      return r;
    },
  };
}

const human = (store: Store): Athlete => athleteOf(store.get().play, PLAYER_ID);

/** Steps the match at a fixed rate, with the AI playing the opponent. */
const Loop = memo(function Loop({
  game,
  pad,
  level,
  explain,
  isPaused,
  hud,
  blend,
  skip,
  announcer,
  keep,
}: {
  game: Store;
  pad: Touch;
  level: AiLevel;
  explain: ExplainStore;
  /** Play is frozen, e.g. while the Marker explains. */
  isPaused: () => boolean;
  hud: HudStore<Hud>;
  /** Where the views draw from: the state before the latest step, and how far past it. */
  blend: Blend<PlayState>;
  /** The result modal was dismissed: end the Marker's pause now. */
  skip: Skip;
  announcer: Announcer;
  /** Saves the match as it stands after a rest, `match`, or forgets it once it's won. */
  keep: (match: MatchState, rests: readonly Rest[]) => void;
}) {
  const ball = useStepLoop({
    pad,
    isPaused,
    blend,
    get: () => game.get().play,
    simOf: (p) => p.sim,
    frame: (input) => {
      if (!skip.take()) return input;
      const g = game.get();
      if (g.play.phase === "called")
        game.set({ ...g, play: { ...g.play, since: g.play.sim.time - CALL_PAUSE } });
      // The key that dismissed the result isn't a swing.
      return { ...input, swing: false };
    },
    step: (input) => {
      const { play: before, memory, rests, strokes: struck } = game.get();
      const view = {
        me: athleteOf(before, OPPONENT_ID),
        sim: before.sim,
        rally: before.rally,
        live: before.phase === "play",
        since: before.since,
      };
      const capsule = playerCapsule(view.me);
      const ai = aiInput(world, view, AI_PRESETS[level], memory, Math.random, capsule);
      const r = playStep(
        world,
        before,
        { [PLAYER_ID]: input, [OPPONENT_ID]: ai.input },
        settings.get().autoHit ? [PLAYER_ID] : [],
      );
      const strokes = struck + strokesIn(before, r.events);
      const rest = decided(before, r.state, strokes);
      const played = rest ? [...rests, rest] : rests;
      game.set({
        play: r.state,
        memory: ai.memory,
        rests: played,
        strokes: rest ? 0 : strokes,
      });
      hear(r.events, length(before.sim.ball.velocity), (p) => athleteOf(before, p).shot);

      const was = athleteOf(before, PLAYER_ID);
      const now = athleteOf(r.state, PLAYER_ID);
      if (choice(was) !== choice(now)) hud.set({ choice: choice(now) });
      for (const n of r.notices) if (n.player === PLAYER_ID) hud.set(describeNotice(n.notice));
      for (const e of r.events) {
        const text = describeEvent(e);
        if (text) hud.set({ event: text });
      }
      if (rest) {
        const result = restResult(r.state.match, rest.outcome, r.calls, LABELS);
        hud.set({ result });
        // Now, not after the Marker's pause: closing the page can't undo a rest.
        keep(result.match, played);
        // The result modal's words, and the Marker's call of the score (213).
        announcer.say(
          // Not "Chase laid. Chase laid: Worse than Two".
          result.why.startsWith(result.title) ? null : result.title,
          result.why,
          result.note,
          callScore(result.match, LABELS),
        );
      } else {
        if (r.calls.length > 0) announcer.say(...r.calls.map((c) => c.message));
        if (r.state.phase !== "called" && hud.get().result) hud.set({ result: null });
      }
      // Explanations wait for the result to close.
      const quiet = r.state.phase !== "play" || r.state.rally.striker === null;
      explainCalls(explain, r.calls, quiet && hud.get().result === null);
      if (r.calls.length > 0)
        hud.set((h) => ({
          calls: [...h.calls, ...r.calls.map((c) => `${c.message} (Law ${c.law})`)].slice(-4),
        }));
      if (before.match !== r.state.match)
        hud.set({
          match: r.state.match,
          call: callScore(r.state.match, LABELS),
          over: r.state.phase === "over",
          ...chasesOf(r.state.match),
        });
    },
  });
  return <BallMesh ball={ball} />;
});

const HELP = [
  "WASD / arrows: move · Space: swing (serving: toss, then swing)",
  "1 drive · 2 cut · 3 lob · 4 boast (serving: 1–8 serve style)",
  "H: hit assist · M: court markings · X: explanations on/off · ?: rules · Esc: pause",
];

function MatchHud({ hud }: { hud: HudStore<Hud> }) {
  const h = useHud(hud, (h) => h);
  // On a phone or small window, only the score and chases: the rest covers the court.
  const full = !useCompact();
  return (
    <div style={hudPanel}>
      <Scoreboard match={h.match} sides={SIDES} />
      <div style={{ color: "#ffffff", margin: "4px 0 2px" }}>{h.call}</div>
      {h.chases.length > 0 && (
        <div style={{ color: "#f28482" }}>
          {h.playingOff ? "Playing for: " : "Chases: "}
          {h.chases.map((c) => c.name).join(" · ")}
        </div>
      )}
      {full && (
        <>
          <div>{h.choice}</div>
          {h.last && <div>{h.last}</div>}
          {h.event && <div style={{ color: "#4cc9f0" }}>{h.event}</div>}
          {h.calls.map((c, i) => (
            <div key={i} style={{ color: "#ffd166" }}>
              {c}
            </div>
          ))}
        </>
      )}
    </div>
  );
}

/** The result modal; play is frozen while it shows. */
function Result({ hud, skip }: { hud: HudStore<Hud>; skip: Skip }) {
  const result = useHud(hud, (h) => h.result);
  const [dismiss] = useState(() => () => {
    skip.request();
    hud.set({ result: null });
  });
  return result && <RestModal result={result} sides={SIDES} onDismiss={dismiss} />;
}

/**
 * The scene's views of the match, made once so the scene can skip re-rendering.
 * The figures and the camera are drawn between steps; the hit assist predicts
 * from the stepped state, as the game does.
 */
function sceneViews(
  game: Store,
  explain: ExplainStore,
  blend: Blend<PlayState>,
): PlayViews & { opponent: PlayerView } {
  const drawnBall = (play: PlayState) =>
    blendVec(blend.prev().sim.ball.position, play.sim.ball.position, blend.t(), BALL_JUMP);
  const soon = createSoon(world);
  const drawn = (id: string) => {
    const prev = blend.prev();
    const t = blend.t();
    const play = game.get().play;
    return {
      athlete: blendAthlete(athleteOf(prev, id), athleteOf(play, id), t),
      time: blendTime(prev.sim.time, play.sim.time, t),
      ball: drawnBall(play),
    };
  };
  return {
    serving: () => human(game).serve !== null,
    player: () => {
      const { sim, rally } = game.get().play;
      return {
        ...drawn(PLAYER_ID),
        soon: settings.get().autoHit ? soon(human(game), sim, rally) : null,
      };
    },
    opponent: () => drawn(OPPONENT_ID),
    assist: () => {
      const me = human(game);
      return { sim: game.get().play.sim, motion: me.motion, end: me.end };
    },
    camera: () => {
      const play = game.get().play;
      const me = drawn(PLAYER_ID).athlete;
      return {
        at: me.motion.position,
        end: me.end,
        ball: play.sim.live ? drawnBall(play) : null,
        focus: focusOf(explain),
      };
    },
  };
}

/** A match to play: a new one with the toss's call, or one to carry on with. */
interface Start {
  readonly from: SavedMatch;
  readonly calls: readonly TeachingEvent[];
}

function MatchGame({ start, onQuit }: { start: Start; onQuit: () => void }) {
  const { setup, match, rests } = start.from;
  const [game] = useState(() =>
    createStore<Game>({ play: playFrom(world, match), memory: FRESH, rests, strokes: 0 }),
  );
  const [keep] = useState(() => (match: MatchState, rests: readonly Rest[]) => {
    savedMatch.set(match.winner === null ? { ...start.from, match, rests } : null);
  });
  const [explain] = useState(() => {
    const store = createExplainStore();
    explainCalls(store, start.calls, true);
    return store;
  });
  const ex = useExplainer(explain);
  const ui = usePlayUi(explain);
  const [pad] = useState(createTouch);
  const touchShown = useTouchShown();
  const compact = useCompact();
  const held = ui.held;
  const [blend] = useState(() => createBlend(game.get().play));
  const [views] = useState(() => sceneViews(game, explain, blend));
  const feature = ex.showing && EXPLANATIONS[ex.showing].feature;
  const [hud] = useState(() =>
    createHud<Hud>({
      match,
      call: callScore(match, LABELS),
      result: null,
      choice: choice(human(game)),
      last: null,
      calls: start.calls.map((c) => `${c.message} (Law ${c.law})`),
      event: null,
      over: false,
      ...chasesOf(match),
    }),
  );
  const over = useHud(hud, (h) => h.over);
  // Frozen while the Marker explains or the result shows.
  const [isPaused] = useState(
    () => () => held() || explain.get().showing !== null || hud.get().result !== null,
  );
  const [skip] = useState(createSkip);
  const announcer = useAnnouncer();

  const me = human(game);
  const { assist } = useSettings();
  return (
    <>
      <PlayScene
        start={{ at: me.motion.position, end: me.end }}
        views={views}
        feature={feature}
        markings={ui.markings}
        assist={assist}
        stopped={ui.menu || ui.rules}
      >
        <Player view={views.opponent} trim={OPPONENT_TRIM} />
        <Loop
          game={game}
          pad={pad}
          level={setup.level}
          explain={explain}
          isPaused={isPaused}
          hud={hud}
          blend={blend}
          skip={skip}
          announcer={announcer}
          keep={keep}
        />
        <HudChases hud={hud} />
      </PlayScene>
      {FPS && <FpsMeter />}
      <MatchHud hud={hud} />
      <Explanation explain={explain} showing={ex.showing} />
      {!ui.menu && !ui.rules && !over && <Result hud={hud} skip={skip} />}
      <PauseMenu ui={ui} explain={explain} leave="Leave the match" onLeave={onQuit} />
      {over && (
        <Summary
          match={game.get().play.match}
          rests={game.get().rests}
          you={PLAYER_ID}
          them={OPPONENT_ID}
          onNew={onQuit}
        />
      )}
      {touchShown
        ? !ui.menu &&
          !ui.rules &&
          !ex.showing &&
          !over && <PlayTouch hud={hud} athlete={() => human(game)} pad={pad} ui={ui} />
        : !compact && (
            <HelpPanel lines={HELP}>
              <div>
                Opponent: {setup.level} · Hit assist: {assist ? "on" : "off"} · Explanations:{" "}
                {ex.on ? "on" : "off"}
              </div>
            </HelpPanel>
          )}
    </>
  );
}

const LEVELS: readonly AiLevel[] = ["easy", "medium", "hard"];

/** A new match, in place of any unfinished one. */
function toss(setup: Setup): Start {
  const { state, calls } = startPlay(world, matchConfig(setup), Math.random, LABELS);
  const from = newMatch(setup, state.match.server);
  savedMatch.set(from);
  return { from, calls };
}

/** The unfinished match on the start panel: its setup and score, and a way back into it. */
function CarryOn({ saved, onCarryOn }: { saved: SavedMatch; onCarryOn: () => void }) {
  const { setup, match } = saved;
  return (
    <div style={{ borderBottom: "1px solid #555", paddingBottom: 12, marginBottom: 12 }}>
      <div>
        Unfinished match: {setup.level},{" "}
        {setup.sets === 1 ? "1 set" : `best of ${String(setup.sets)} sets`}
        {setup.suddenDeath && ", sudden death"}
      </div>
      <Scoreboard match={match} sides={SIDES} />
      <div style={{ color: "#ffffff", margin: "4px 0 8px" }}>
        {callScore(match, LABELS)}
        {match.faults === 1 && ". Second service"}
      </div>
      <button onClick={onCarryOn}>Carry on</button>
      <span style={{ color: "#999", marginLeft: 12 }}>A new match replaces this one.</span>
    </div>
  );
}

function StartPanel({ onStart }: { onStart: (s: Start) => void }) {
  const saved = savedMatch.get();
  const setup = useSettings().match;
  const setSetup = (match: Setup) => {
    settings.set({ match });
  };
  const row = {
    display: "flex",
    flexWrap: "wrap",
    gap: 8,
    alignItems: "center",
    margin: "8px 0",
  } as const;
  return (
    <div style={{ position: "fixed", inset: 0, background: "#101418" }}>
      <div style={centred}>
        <div style={{ fontSize: 18, marginBottom: 8 }}>Real tennis: a match</div>
        {saved && (
          <CarryOn
            saved={saved}
            onCarryOn={() => {
              onStart({ from: saved, calls: [] });
            }}
          />
        )}
        <div style={row}>
          Opponent:
          {LEVELS.map((level) => (
            <label key={level}>
              <input
                type="radio"
                checked={setup.level === level}
                onChange={() => {
                  setSetup({ ...setup, level });
                }}
              />{" "}
              {level}
            </label>
          ))}
        </div>
        <div style={row}>
          Best of:
          {([1, 3, 5] as const).map((sets) => (
            <label key={sets}>
              <input
                type="radio"
                checked={setup.sets === sets}
                onChange={() => {
                  setSetup({ ...setup, sets });
                }}
              />{" "}
              {sets} {sets === 1 ? "set" : "sets"}
            </label>
          ))}
        </div>
        <div style={row}>
          <label>
            <input
              type="checkbox"
              checked={setup.suddenDeath}
              onChange={(e) => {
                setSetup({ ...setup, suddenDeath: e.target.checked });
              }}
            />{" "}
            Sudden death at forty all (Law 12.1(b))
          </label>
        </div>
        <button
          onClick={() => {
            onStart(toss(setup));
          }}
        >
          Toss for service and play
        </button>
        <a href="?" style={{ color: HIGHLIGHT, marginLeft: 12 }}>
          Menu
        </a>
      </div>
    </div>
  );
}

/** A singles match against the AI (060). */
export function Match() {
  const [start, setStart] = useState<Start | null>(null);
  // One canvas for every match: the start panel covers it (212).
  return (
    <PlayStage>
      {start ? (
        <MatchGame
          start={start}
          onQuit={() => {
            setStart(null);
          }}
        />
      ) : (
        <StartPanel onStart={setStart} />
      )}
    </PlayStage>
  );
}
