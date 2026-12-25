export type AiLevel = "easy" | "medium" | "hard";

/** How well the AI plays. ⚠ verify, all of them: starting points to tune in play. */
export interface AiPreset {
  /** Seconds before it reacts to the ball changing course. */
  readonly reaction: number;
  /** How far off its idea of where to stand is, in metres per second ahead. */
  readonly noise: number;
  /** Spread of its swing timing, in seconds. */
  readonly timing: number;
  /** Its top speed, as a fraction of a sprint. */
  readonly speed: number;
  /** Spread of its aim, as move input. */
  readonly aim: number;
  /** How often it goes for a winner rather than a safe cut. */
  readonly ambition: number;
  /** How often it plays for a good chase, rather than a plain safe cut. */
  readonly craft: number;
  /** How often it looks for a drive, played only if its forecast is good. */
  readonly drive: number;
  /** The same for a boast, at a ball near enough to the net. */
  readonly boast: number;
  /** How often it checks that its usual cut won't lose the rest, and drives instead if it would. */
  readonly counter: number;
  /** How often it weighs up letting the ball go. */
  readonly judgement: number;
  /** It lets the ball go when leaving it is worth more than this (0 to 1). */
  readonly keep: number;
  /** Weights for each of SERVE_STYLES. */
  readonly serves: readonly number[];
}

export const AI_PRESETS: Readonly<Record<AiLevel, AiPreset>> = {
  easy: {
    reaction: 0.31,
    noise: 0.42,
    timing: 0.047,
    speed: 0.69,
    aim: 0.5,
    ambition: 0.05,
    drive: 0.003,
    boast: 0.01,
    counter: 0.1,
    craft: 0.1,
    judgement: 0.1,
    keep: 0.6,
    serves: [4, 1, 0, 1, 0, 0, 0, 0],
  },
  medium: {
    reaction: 0.25,
    noise: 0.42,
    timing: 0.028,
    speed: 0.75,
    aim: 0.3,
    ambition: 0.15,
    drive: 0.045,
    boast: 0.19,
    counter: 1,
    craft: 0.5,
    judgement: 0.5,
    keep: 0.6,
    serves: [4, 1, 2, 1, 1, 0, 1, 0],
  },
  hard: {
    reaction: 0.15,
    noise: 0.37,
    timing: 0.022,
    speed: 0.9,
    aim: 0.15,
    ambition: 0.3,
    drive: 0.135,
    boast: 0.36,
    counter: 1,
    craft: 0.9,
    judgement: 0.95,
    keep: 0.6,
    serves: [3, 1, 2, 1, 2, 1, 1, 1],
  },
};
