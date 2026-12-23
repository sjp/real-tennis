/**
 * Times the AI's thinking in seeded one-set matches, for keeping its worst step
 * well inside a frame (251). Each match is the same every time, so it's
 * played several times and each step counts at its fastest: that leaves out
 * garbage collection and whatever else the machine is doing.
 * Usage: npm run ai:timing -- [a] [b] [matches] [first seed] [runs]
 */
import { performance } from "node:perf_hooks";
import { aiInput, FRESH, type AiMemory } from "../src/ai/ai.ts";
import { viewOf } from "../src/ai/headless.ts";
import { AI_PRESETS, type AiLevel } from "../src/ai/presets.ts";
import { standardCourt } from "../src/court/standard.ts";
import { athleteOf, playStep, startPlay } from "../src/game/play.ts";
import { playerCapsule } from "../src/game/player.ts";
import { createWorld } from "../src/sim/world.ts";
import { seeded } from "../src/util/random.ts";

const world = createWorld(standardCourt);
const [a = "hard", b = "hard", count = "3", first = "1", runs = "5"] = process.argv.slice(2);
const levels = [a, b] as AiLevel[];
if (!levels.every((l) => l in AI_PRESETS))
  throw new Error(`Levels are ${Object.keys(AI_PRESETS).join(", ")}`);
const players = ["A", "B"] as const;
const presets = { A: AI_PRESETS[levels[0]!], B: AI_PRESETS[levels[1]!] };

/** The time each call to `aiInput` takes in the match from `seed`, in ms. */
function times(seed: number): number[] {
  const random = seeded(seed);
  const labels = { A: "A", B: "B" };
  let s = startPlay(world, { players, sets: 1, suddenDeath: false }, random, labels).state;
  const memory: Record<string, AiMemory> = { A: FRESH, B: FRESH };
  const out: number[] = [];
  while (s.phase !== "over") {
    const input = (id: "A" | "B") => {
      const view = viewOf(s, id);
      const capsule = playerCapsule(athleteOf(s, id));
      const from = performance.now();
      const r = aiInput(world, view, presets[id], memory[id]!, random, capsule);
      out.push(performance.now() - from);
      memory[id] = r.memory;
      return r.input;
    };
    s = playStep(world, s, { A: input("A"), B: input("B") }).state;
  }
  return out;
}

// Warm up first, so nothing is timed before it's compiled.
times(Number(first));
const once: number[] = [];
const best: number[] = [];
for (let seed = Number(first); seed < Number(first) + Number(count); seed++) {
  let fastest = times(seed);
  for (const t of fastest) once.push(t);
  for (let run = 1; run < Number(runs); run++) {
    const again = times(seed);
    fastest = fastest.map((t, i) => Math.min(t, again[i]!));
  }
  for (const t of fastest) best.push(t);
}

console.log(`A (${a}) v B (${b}), ${count} one-set matches from seed ${first}`);
for (const [name, all] of [
  ["one run", once],
  [`fastest of ${runs}`, best],
] as const) {
  const sorted = all.toSorted((x, y) => x - y);
  const at = (q: number) => sorted[Math.floor(q * (sorted.length - 1))]!.toFixed(3);
  const over = (ms: number) => String(sorted.filter((t) => t > ms).length);
  const mean = sorted.reduce((x, y) => x + y, 0) / sorted.length;
  console.log(
    `${name}: ${String(sorted.length)} steps, mean ${mean.toFixed(4)} ms, p99.9 ${at(0.999)}, ` +
      `p99.99 ${at(0.9999)}, longest ${at(1)}; over 1 ms ${over(1)}, 2 ms ${over(2)}, ` +
      `4 ms ${over(4)}, 8 ms ${over(8)}`,
  );
}
