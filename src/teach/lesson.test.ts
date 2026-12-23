import { describe, expect, it } from "vitest";
import { aiInput, FRESH } from "../ai/ai.ts";
import { AI_PRESETS } from "../ai/presets.ts";
import { standardCourt as court } from "../court/standard.ts";
import { playerCapsule } from "../game/player.ts";
import type { InputState } from "../input/input.ts";
import { createWorld, STEP } from "../sim/world.ts";
import { seeded } from "../util/random.ts";
import { learner, lessonStep, startLesson, type LessonState } from "./lesson.ts";
import { LESSONS, type StepView } from "./lessons.ts";

const world = createWorld(court);
const NONE: InputState = { move: { x: 0, y: 0 }, sprint: false, swing: false, select: null };
/** Long enough for any lesson the stand-in can complete, in steps (5 minutes). */
const LIMIT = 240 * 300;

/** What the lesson tells the learner to do, which the AI doesn't do by itself. */
const ADVICE: Readonly<Record<string, { shot: number; aim: InputState["move"] }>> = {
  openings: { shot: 3, aim: { x: 0, y: 1 } },
  hazardChase: { shot: 3, aim: { x: 0, y: -1 } },
  tambour: { shot: 1, aim: { x: 1, y: 0 } },
};

/** Plays a lesson with the Hard AI standing in for the learner. */
function playLesson(id: string, seed: number, advice = ADVICE[id]): LessonState {
  const lesson = LESSONS.find((l) => l.id === id)!;
  const random = seeded(seed);
  let s = startLesson(world, lesson);
  let memory = FRESH;
  for (let i = 0; i < LIMIT && !s.done; i++) {
    const g = s.game;
    const me = learner(s);
    const view =
      g.kind === "drill"
        ? g.practice.rally && {
            me,
            sim: g.practice.sim,
            rally: g.practice.rally,
            live: true,
            since: g.fed,
          }
        : {
            me,
            sim: g.play.sim,
            rally: g.play.rally,
            live: g.play.phase === "play",
            since: g.play.since,
          };
    let input = NONE;
    if (view) {
      const r = aiInput(world, view, AI_PRESETS.hard, memory, random, playerCapsule(me));
      input = r.input;
      memory = r.memory;
    }
    if (advice && me.swing !== null) input = { ...input, move: advice.aim };
    if (advice && me.shot !== ["drive", "cut", "lob", "boast"][advice.shot - 1])
      input = { ...input, select: advice.shot };
    s = lessonStep(world, s, input, random).state;
  }
  return s;
}

describe("lessons", () => {
  it.each(LESSONS.map((l) => l.id))("%s can be completed", (id) => {
    expect(playLesson(id, 1).done).toBe(true);
  });

  it("can be completed with a drive into the Dedans, as the openings lesson says (252)", () => {
    expect(playLesson("openings", 1, { shot: 1, aim: { x: 0, y: 1 } }).done).toBe(true);
  });

  it("counts the tambour only off the learner's own stroke", () => {
    const tambour = LESSONS.find((l) => l.id === "tambour")!;
    const view = (striker: string): StepView => ({
      calls: [],
      events: [{ type: "tambourHit", time: 0, position: { x: 0, y: 0, z: 0 }, surface: "tambour" }],
      rally: { setup: {}, striker } as never,
      decided: null,
      end: "service",
    });
    expect(tambour.scores(view("human"))).toBe(true);
    expect(tambour.scores(view("machine"))).toBe(false);
  });
});

describe("the serving drill's timer (244)", () => {
  const serving = LESSONS.find((l) => l.id === "serving")!;
  const SWING: InputState = { ...NONE, swing: true };
  const RIGHT: InputState = { ...NONE, move: { x: 1, y: 0 } };

  const practice = (s: LessonState) => {
    if (s.game.kind !== "drill") throw new Error("serving is a drill");
    return s.game.practice;
  };
  const run = (s: LessonState, seconds: number, input = NONE) => {
    for (let i = 0; i < Math.round(seconds / STEP); i++)
      s = lessonStep(world, s, input, () => 0.5).state;
    return s;
  };
  /** The learner with the first ball in hand. */
  const ready = () => {
    let s = startLesson(world, serving);
    while (practice(s).serve !== "ready") s = run(s, STEP);
    return s;
  };

  it("leaves a learner holding the ball where they are", () => {
    const moved = run(run(ready(), 0.5, RIGHT), 0.5);
    const at = practice(moved).motion.position;
    expect(at).not.toEqual(practice(ready()).motion.position);
    const later = practice(run(moved, 30));
    expect(later.serve).toBe("ready");
    expect(later.motion.position).toEqual(at);
  });

  it("counts a good service tossed after 9.9 s", () => {
    // Stands in for the learner's timing: the first swing that scores.
    const tossed = run(run(ready(), 9.9), STEP, SWING);
    expect(practice(tossed).serve).toBe("tossed");
    const scored = Array.from({ length: 20 }, (_, i) => (i + 1) * 0.05).some((wait) => {
      const struck = run(run(tossed, wait), STEP, SWING);
      return run(struck, 6).progress === 1;
    });
    expect(scored).toBe(true);
  });

  it("still replaces a rest that never ends", () => {
    let s = run(run(ready(), 15), STEP, SWING);
    const stuck = practice(s).sim;
    let seconds = 0;
    while (practice(s).serve === "tossed" && seconds < 20) {
      // The ball hangs in the air.
      const p = practice(s);
      const sim = { ...stuck, time: p.sim.time };
      s = { ...s, game: { ...s.game, practice: { ...p, sim } } as LessonState["game"] };
      s = run(s, STEP);
      seconds += STEP;
    }
    expect(practice(s).serve).toBe("ready");
    expect(seconds).toBeCloseTo(10, 1);
  });
});

describe("lesson text", () => {
  it("names the chase the playOff lesson really sets up (233)", () => {
    const lesson = LESSONS.find((l) => l.id === "playOff")!;
    if (lesson.setup.kind !== "match") throw new Error("playOff is a match lesson");
    const chase = lesson.setup.match(court).playOff[0]!;
    expect(lesson.intro[0]).toContain(`"${chase.name}"`);
  });
});
